import * as NodeNet from "node:net";
import * as Clock from "effect/Clock";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { SqlError } from "effect/sql/SqlError";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { timingSafeEqualBase64Url } from "../../auth/utils.ts";
import type { DesktopPeerConnector } from "./connector.ts";
import {
  type DesktopPeerBinding,
  DESKTOP_PEER_EXCHANGE_PATH,
  DESKTOP_PEER_LIMITS,
  DESKTOP_PEER_REVOKE_PATH,
  type DesktopPeerRevocation,
  isJsonContentType,
  makeDesktopPeerLimiter,
  parseDesktopPeerExchangeRequest,
  parseDesktopPeerRevocation,
} from "./protocol.ts";

const NO_STORE_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} as const;

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function json(status: number, body: unknown): HttpServerResponse.HttpServerResponse {
  return HttpServerResponse.text(encodeJson(body), {
    status,
    contentType: "application/json",
    headers: NO_STORE_HEADERS,
  });
}

export interface DesktopPeerBootstrap {
  readonly credential: string;
  readonly expiresAtMs: number;
}

export interface DesktopPeerExchangeDeps {
  /** `ATUM_WORK_DESKTOP_PEER_ENABLED=1`; anything else answers 404 as if the route were absent. */
  readonly enabled: boolean;
  /** Null without a loopback connector URL and token: 503. */
  readonly connector: DesktopPeerConnector | null;
  readonly environmentId: Effect.Effect<string>;
  /** None when this assertion already minted a credential. */
  readonly mintBootstrap: (
    binding: DesktopPeerBinding,
  ) => Effect.Effect<Option.Option<DesktopPeerBootstrap>, { readonly _tag: string }>;
}

type BodyRead =
  | { readonly ok: true; readonly parsed: unknown }
  | { readonly ok: false; readonly error: "body_too_large" | "invalid_request" };

const refuseBody = (error: "body_too_large" | "invalid_request"): BodyRead => ({
  ok: false,
  error,
});

const readBoundedJson = Effect.fn("desktopPeer.readBoundedJson")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const maxBytes = DESKTOP_PEER_LIMITS.maxRequestBodyBytes;
  const declared = Number(request.headers["content-length"]);
  if (Number.isFinite(declared) && declared > maxBytes) return refuseBody("body_too_large");
  let total = 0;
  const collected = yield* request.stream.pipe(
    Stream.takeUntil(
      (chunk) => {
        total += chunk.byteLength;
        return total > maxBytes;
      },
      { excludeLast: true },
    ),
    Stream.runCollect,
    Effect.option,
  );
  if (total > maxBytes) return refuseBody("body_too_large");
  if (collected._tag === "None") return refuseBody("invalid_request");
  const parsed = decodeJsonOption(Buffer.concat(collected.value).toString("utf8"));
  if (Option.isNone(parsed)) return refuseBody("invalid_request");
  return { ok: true, parsed: parsed.value } satisfies BodyRead;
});

/** `POST /api/atum/desktop-peer/exchange`: an approved assertion becomes a one-time credential. */
export const makeDesktopPeerExchangeHandler = (deps: DesktopPeerExchangeDeps) => {
  const admit = makeDesktopPeerLimiter();
  return Effect.gen(function* () {
    if (!deps.enabled) return json(404, { error: "not_found" });
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.method !== "POST") return json(400, { error: "invalid_request" });
    if (deps.connector === null) return json(503, { error: "unavailable" });
    const remote = Option.getOrUndefined(request.remoteAddress);
    const forwarded = request.headers["cf-connecting-ip"];
    // Only the local tunnel forwards a client address. The global budget applies to every caller.
    const address =
      (remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1") &&
      forwarded &&
      NodeNet.isIP(forwarded) !== 0
        ? forwarded
        : (remote ?? "unknown");
    if (!admit(address, yield* Clock.currentTimeMillis)) {
      return json(429, { error: "rate_limited" });
    }
    if (!isJsonContentType(request.headers["content-type"])) {
      return json(400, { error: "invalid_request" });
    }
    const body = yield* readBoundedJson(request);
    if (!body.ok) return json(400, { error: body.error });
    const exchange = parseDesktopPeerExchangeRequest(body.parsed);
    if (exchange === null) return json(400, { error: "invalid_request" });

    const environmentId = yield* deps.environmentId;
    const verdict = yield* deps.connector.verify({
      assertion: exchange.assertion,
      environmentId,
    });
    if (!verdict.ok) {
      return json(verdict.status, {
        error: verdict.status === 503 ? "unavailable" : "not_approved",
      });
    }
    const { binding } = verdict;
    const admission = yield* deps.connector.check({ action: "exchange", binding });
    if (admission.status !== "current") {
      return admission.status === "unavailable"
        ? json(503, { error: "unavailable" })
        : json(403, { error: "not_approved" });
    }
    const minted = yield* deps.mintBootstrap(binding);
    if (minted._tag === "None") return json(401, { error: "not_approved" });
    return json(200, {
      bootstrapToken: minted.value.credential,
      environmentId,
      expiresAtMs: minted.value.expiresAtMs,
    });
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Desktop peer exchange failed", { cause }).pipe(
        Effect.as(json(503, { error: "unavailable" })),
      ),
    ),
  );
};

export const makeDesktopPeerRoute = (deps: DesktopPeerExchangeDeps) =>
  HttpRouter.add("POST", DESKTOP_PEER_EXCHANGE_PATH, makeDesktopPeerExchangeHandler(deps));

export interface DesktopPeerRevokeDeps {
  readonly connectorToken: string | undefined;
  readonly endPeers: (notice: DesktopPeerRevocation) => Effect.Effect<void, SqlError>;
}

/** 204 only once the removal is stored; Desktop keeps any other answer owed and sends it again. */
export const makeDesktopPeerRevokeRoute = (deps: DesktopPeerRevokeDeps) =>
  HttpRouter.add(
    "POST",
    DESKTOP_PEER_REVOKE_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const token = deps.connectorToken;
      const presented = /^Bearer ([A-Za-z0-9_-]+)$/u.exec(request.headers.authorization ?? "")?.[1];
      if (
        token === undefined ||
        presented === undefined ||
        !timingSafeEqualBase64Url(presented, token)
      ) {
        return json(401, { error: "unauthorized" });
      }
      const body = yield* readBoundedJson(request);
      const notice = body.ok ? parseDesktopPeerRevocation(body.parsed) : null;
      if (notice === null) return json(400, { error: "invalid_request" });
      yield* deps.endPeers(notice);
      return HttpServerResponse.empty({ status: 204, headers: NO_STORE_HEADERS });
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Desktop peer removal was not recorded", { cause }).pipe(
          Effect.as(json(503, { error: "unavailable" })),
        ),
      ),
    ),
  );
