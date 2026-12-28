/**
 * HTTP router and managed-tunnel ingress adapter for the Company Door (`/atum/company/v1/*`)
 * and loopback-only host control routes (`/atum/company/v1/local/*`, `/atum/company/v1/identity`).
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Constant-time bearer check and raw Node HTTP tunnel ingress adapter.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Managed tunnel ingress raw HTTP handler.
import type * as NodeHttp from "node:http";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";

import * as CheckpointDiffQuery from "../../checkpointing/CheckpointDiffQuery.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as OrchestrationEventStore from "../../persistence/OrchestrationEventStore.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { makeCompanyConnectorClient } from "./companyConnectorClient.ts";
import {
  CompanyDoorService,
  makeCompanyDoorService,
  type CompanyDoorResponse,
  type CompanyDoorServiceShape,
} from "./companyDoorService.ts";
import { CompanyMode, isCompanyDoorMounted } from "./companyMode.ts";
import { makeCompanySigningKey } from "./companySigningKey.ts";
import {
  COMPANY_WORK_AUTH_SCHEME,
  COMPANY_WORK_CONTRACT_HEADER,
  COMPANY_WORK_CONTRACT_HEADER_VALUE,
  COMPANY_WORK_DOOR_PREFIX,
  COMPANY_WORK_DOOR_REFUSAL_STATUS,
  COMPANY_WORK_LIMITS,
  type CompanyWorkDoorRefusalCode,
} from "./companyProtocol.ts";
import {
  COMPANY_LOOPBACK_IDENTITY_PATH,
  CompanyDoorTunnelHandlerRegistry,
  isCompanyLoopbackOnlyPath,
  isRequestViaManagedOrRemoteOrigin,
  type CompanyDoorRawHandler,
} from "./companyRemoteSurface.ts";
import { CompanyDoorStore } from "./companyStore.ts";

const NO_STORE_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} as const;

function jsonDoorResponse(response: CompanyDoorResponse): HttpServerResponse.HttpServerResponse {
  const encoded = JSON.stringify(response.body);
  if (Buffer.byteLength(encoded, "utf8") > COMPANY_WORK_LIMITS.maxResponseBodyBytes) {
    return HttpServerResponse.text(JSON.stringify({ error: "body_too_large" }), {
      status: 413,
      contentType: "application/json",
      headers: NO_STORE_HEADERS,
    });
  }
  return HttpServerResponse.text(encoded, {
    status: response.status,
    contentType: "application/json",
    headers: NO_STORE_HEADERS,
  });
}

function refusalResponse(code: CompanyWorkDoorRefusalCode): HttpServerResponse.HttpServerResponse {
  return jsonDoorResponse({
    status: COMPANY_WORK_DOOR_REFUSAL_STATUS[code],
    body: { error: code },
  });
}

function safeJsonParse(
  rawText: string,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  try {
    return { ok: true, value: JSON.parse(rawText) as unknown };
  } catch {
    return { ok: false };
  }
}

function isDirectLoopbackRequest(request: HttpServerRequest.HttpServerRequest): boolean {
  const sourceSocket = (
    request.source as { readonly socket?: { readonly remoteAddress?: string } } | undefined
  )?.socket;
  const rawRemote = Option.getOrUndefined(request.remoteAddress) ?? sourceSocket?.remoteAddress;
  if (rawRemote === undefined) return false;
  return !isRequestViaManagedOrRemoteOrigin({
    headers: request.headers as Readonly<Record<string, string | string[] | undefined>>,
    remoteAddress: rawRemote,
  });
}

function hasValidLocalBearer(
  authHeader: string | string[] | undefined,
  expectedToken: string | undefined,
): boolean {
  if (!expectedToken || expectedToken.length === 0) return false;
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (typeof raw !== "string") return false;
  const actual = Buffer.from(raw, "utf8");
  const expected = Buffer.from(`Bearer ${expectedToken}`, "utf8");
  return actual.length === expected.length && NodeCrypto.timingSafeEqual(actual, expected);
}

function extractCompanyAssertion(authHeader: string | string[] | undefined): string | null {
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (typeof raw !== "string") return null;
  const prefix = `${COMPANY_WORK_AUTH_SCHEME} `;
  if (!raw.startsWith(prefix)) return null;
  const token = raw.slice(prefix.length).trim();
  return token.length > 0 ? token : null;
}

function hasValidCompanyContractHeader(header: string | string[] | undefined): boolean {
  const raw = Array.isArray(header) ? header[0] : header;
  return typeof raw === "string" && raw.trim() === COMPANY_WORK_CONTRACT_HEADER_VALUE;
}

function parseUrlParts(rawUrl: string): {
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
} {
  try {
    const parsed = new URL(rawUrl, "http://127.0.0.1");
    return { pathname: parsed.pathname, searchParams: parsed.searchParams };
  } catch {
    return { pathname: rawUrl.split("?", 1)[0] ?? "/", searchParams: new URLSearchParams() };
  }
}

function decodeParam(raw: string | undefined): string {
  if (raw === undefined) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
}

const BODY_TOO_LARGE_TAG = "CompanyDoorBodyTooLarge" as const;

const readBoundedRequestBody = Effect.fn("companyDoorHttp.readBoundedRequestBody")(function* (
  request: HttpServerRequest.HttpServerRequest,
  maxBytes: number = COMPANY_WORK_LIMITS.maxRequestBodyBytes,
) {
  const contentLength = request.headers["content-length"];
  if (contentLength !== undefined) {
    const numeric = Number(contentLength);
    if (Number.isFinite(numeric) && numeric > maxBytes) {
      return { ok: false as const, code: "body_too_large" as const };
    }
  }
  type CollectedBody =
    | { readonly ok: true; readonly chunks: ReadonlyArray<Uint8Array> }
    | { readonly ok: false; readonly code: "body_too_large" };
  const collected: CollectedBody = yield* request.stream.pipe(
    Stream.runFoldEffect(
      () => ({ chunks: [] as Array<Uint8Array>, total: 0 }),
      (acc, chunk) => {
        const nextTotal = acc.total + chunk.byteLength;
        if (nextTotal > maxBytes) {
          return Effect.fail({ _tag: BODY_TOO_LARGE_TAG } as const);
        }
        acc.chunks.push(chunk);
        return Effect.succeed({ chunks: acc.chunks, total: nextTotal });
      },
    ),
    Effect.map((acc): CollectedBody => ({ ok: true, chunks: acc.chunks })),
    Effect.catch((error): Effect.Effect<CollectedBody> =>
      typeof error === "object" &&
      error !== null &&
      "_tag" in error &&
      error._tag === BODY_TOO_LARGE_TAG
        ? Effect.succeed({ ok: false, code: "body_too_large" })
        : Effect.succeed({ ok: true, chunks: [] }),
    ),
  );
  if (!collected.ok) {
    return collected;
  }
  const rawText = Buffer.concat(collected.chunks).toString("utf8");
  if (rawText.trim().length === 0) {
    return { ok: true as const, parsed: {} as unknown };
  }
  const parsed = safeJsonParse(rawText);
  return parsed.ok
    ? { ok: true as const, parsed: parsed.value }
    : { ok: false as const, code: "bad_signature" as const };
});

export interface CompanyLocalRoutesOptions {
  readonly door: CompanyDoorServiceShape;
  readonly connectorToken: string | undefined;
}

/**
 * Loopback-only host control routes (`/atum/company/v1/local/*` + `/atum/company/v1/identity`).
 * Active whenever Company Mode is active — INCLUDING when `mountDoor: false`.
 */
export function makeCompanyLocalRoutesLayer(options: CompanyLocalRoutesOptions) {
  const { door, connectorToken } = options;

  const withLoopbackLocalAuth = Effect.fn("companyDoorHttp.withLoopbackLocalAuth")(function* <R>(
    handler: (ctx: {
      readonly request: HttpServerRequest.HttpServerRequest;
    }) => Effect.Effect<CompanyDoorResponse, never, R>,
  ) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    // Always 404 when reached via tunnel, forwarded headers, or non-loopback address.
    if (!isDirectLoopbackRequest(request)) {
      return HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE_HEADERS });
    }
    if (!hasValidLocalBearer(request.headers.authorization, connectorToken)) {
      return jsonDoorResponse({ status: 401, body: { error: "unauthorized" } });
    }
    const response = yield* handler({ request });
    return jsonDoorResponse(response);
  });

  return Layer.mergeAll(
    HttpRouter.add(
      "GET",
      `${COMPANY_WORK_DOOR_PREFIX}/local/identity`,
      withLoopbackLocalAuth(() => door.getLocalIdentity()),
    ),
    HttpRouter.add(
      "GET",
      COMPANY_LOOPBACK_IDENTITY_PATH,
      withLoopbackLocalAuth(() => door.getLocalIdentity()),
    ),
    HttpRouter.add(
      "POST",
      `${COMPANY_WORK_DOOR_PREFIX}/local/countersign`,
      withLoopbackLocalAuth(({ request }) =>
        Effect.gen(function* () {
          const body = yield* readBoundedRequestBody(request);
          if (!body.ok) {
            return {
              status: body.code === "body_too_large" ? 413 : 400,
              body: {
                error: body.code === "body_too_large" ? "body_too_large" : "invalid_request",
              },
            };
          }
          return yield* door.postLocalCountersign(body.parsed);
        }),
      ),
    ),
    HttpRouter.add(
      "POST",
      `${COMPANY_WORK_DOOR_PREFIX}/local/member-erased`,
      withLoopbackLocalAuth(({ request }) =>
        Effect.gen(function* () {
          const body = yield* readBoundedRequestBody(request);
          if (!body.ok) {
            return {
              status: body.code === "body_too_large" ? 413 : 400,
              body: {
                error: body.code === "body_too_large" ? "body_too_large" : "invalid_request",
              },
            };
          }
          return yield* door.postLocalMemberErased(body.parsed);
        }),
      ),
    ),
  );
}

export interface CompanyDoorRoutesOptions {
  readonly door: CompanyDoorServiceShape;
}

/**
 * External Company Door routes (`/atum/company/v1/*`, Plan §11.2, `spec/company-work/v1`).
 * Mounted ONLY when Company Mode is active AND `mountDoor: true`.
 */
export function makeCompanyDoorRoutesLayer(options: CompanyDoorRoutesOptions) {
  const { door } = options;

  const withCompanyAdmission = Effect.fn("companyDoorHttp.withCompanyAdmission")(function* <R>(
    handler: (ctx: {
      readonly request: HttpServerRequest.HttpServerRequest;
      readonly pathname: string;
      readonly searchParams: URLSearchParams;
      readonly admitted: Extract<
        Effect.Success<ReturnType<CompanyDoorServiceShape["admit"]>>,
        { readonly ok: true }
      >["admitted"];
    }) => Effect.Effect<CompanyDoorResponse, never, R>,
  ) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (!hasValidCompanyContractHeader(request.headers[COMPANY_WORK_CONTRACT_HEADER])) {
      return refusalResponse("contract_unsupported");
    }
    const assertion = extractCompanyAssertion(request.headers.authorization);
    if (assertion === null) {
      return refusalResponse("authority_changed");
    }
    const { pathname, searchParams } = parseUrlParts(request.url);
    const outcome = yield* door.admit({ assertion });
    if (!outcome.ok) {
      return refusalResponse(outcome.code);
    }
    const response = yield* handler({
      request,
      pathname,
      searchParams,
      admitted: outcome.admitted,
    });
    return jsonDoorResponse(response);
  });

  return Layer.mergeAll(
    HttpRouter.add(
      "GET",
      `${COMPANY_WORK_DOOR_PREFIX}/status`,
      withCompanyAdmission(({ admitted }) => door.getStatus(admitted)),
    ),
    HttpRouter.add(
      "GET",
      `${COMPANY_WORK_DOOR_PREFIX}/threads`,
      withCompanyAdmission(({ admitted, searchParams }) => {
        const extraQueryKeys: Array<string> = [];
        for (const key of searchParams.keys()) {
          if (key !== "group" && key !== "cursor") {
            extraQueryKeys.push(key);
          }
        }
        return door.listThreads({
          admitted,
          group: searchParams.get("group"),
          cursor: searchParams.get("cursor"),
          extraQueryKeys,
        });
      }),
    ),
    HttpRouter.add(
      "GET",
      `${COMPANY_WORK_DOOR_PREFIX}/threads/:id`,
      withCompanyAdmission(({ admitted }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          return yield* door.getThreadDetail({
            admitted,
            threadId: decodeParam(params.id),
          });
        }),
      ),
    ),
    HttpRouter.add(
      "GET",
      `${COMPANY_WORK_DOOR_PREFIX}/threads/:id/history`,
      withCompanyAdmission(({ admitted, searchParams }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          return yield* door.getThreadHistory({
            admitted,
            threadId: decodeParam(params.id),
            cursor: searchParams.get("cursor"),
          });
        }),
      ),
    ),
    HttpRouter.add(
      "GET",
      `${COMPANY_WORK_DOOR_PREFIX}/threads/:id/events`,
      withCompanyAdmission(({ admitted, searchParams }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          const waitRaw = searchParams.get("wait");
          let waitSeconds = 0;
          if (waitRaw !== null) {
            if (!/^[0-9]{1,2}$/u.test(waitRaw)) {
              return { status: 400, body: { error: "bad_signature" } };
            }
            waitSeconds = Number(waitRaw);
            if (
              !Number.isInteger(waitSeconds) ||
              waitSeconds < 0 ||
              waitSeconds > COMPANY_WORK_LIMITS.eventsWaitMaxSeconds
            ) {
              return { status: 400, body: { error: "bad_signature" } };
            }
          }
          return yield* door.pollThreadEvents({
            admitted,
            threadId: decodeParam(params.id),
            after: searchParams.get("after"),
            waitSeconds,
          });
        }),
      ),
    ),
    HttpRouter.add(
      "GET",
      `${COMPANY_WORK_DOOR_PREFIX}/threads/:id/turns/:ordinal/diff`,
      withCompanyAdmission(({ admitted }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          return yield* door.getTurnDiff({
            admitted,
            threadId: decodeParam(params.id),
            ordinalRaw: decodeParam(params.ordinal),
          });
        }),
      ),
    ),
    HttpRouter.add(
      "POST",
      `${COMPANY_WORK_DOOR_PREFIX}/threads/:id/reply`,
      withCompanyAdmission(({ admitted, request }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          const body = yield* readBoundedRequestBody(request);
          if (!body.ok) {
            return {
              status: COMPANY_WORK_DOOR_REFUSAL_STATUS[body.code],
              body: { error: body.code },
            };
          }
          return yield* door.postReply({
            admitted,
            threadId: decodeParam(params.id),
            body: body.parsed,
          });
        }),
      ),
    ),
    HttpRouter.add(
      "POST",
      `${COMPANY_WORK_DOOR_PREFIX}/threads/:id/stop`,
      withCompanyAdmission(({ admitted, request }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          const body = yield* readBoundedRequestBody(request);
          if (!body.ok) {
            return {
              status: COMPANY_WORK_DOOR_REFUSAL_STATUS[body.code],
              body: { error: body.code },
            };
          }
          return yield* door.postStop({
            admitted,
            threadId: decodeParam(params.id),
            body: body.parsed,
          });
        }),
      ),
    ),
    HttpRouter.add(
      "POST",
      `${COMPANY_WORK_DOOR_PREFIX}/threads/:id/requests/:requestId/deny`,
      withCompanyAdmission(({ admitted, request }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          const body = yield* readBoundedRequestBody(request);
          if (!body.ok) {
            return {
              status: COMPANY_WORK_DOOR_REFUSAL_STATUS[body.code],
              body: { error: body.code },
            };
          }
          return yield* door.postDeny({
            admitted,
            threadId: decodeParam(params.id),
            requestId: decodeParam(params.requestId),
            body: body.parsed,
          });
        }),
      ),
    ),
    HttpRouter.add(
      "POST",
      `${COMPANY_WORK_DOOR_PREFIX}/threads/:id/requests/:requestId/decision`,
      withCompanyAdmission(({ admitted, request }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          const body = yield* readBoundedRequestBody(request);
          if (!body.ok) {
            return {
              status: COMPANY_WORK_DOOR_REFUSAL_STATUS[body.code],
              body: { error: body.code },
            };
          }
          return yield* door.postDeny({
            admitted,
            threadId: decodeParam(params.id),
            requestId: decodeParam(params.requestId),
            body: body.parsed,
          });
        }),
      ),
    ),
    // Binding Gate G-ACP HOLD: strictly refuse AllowOnce, Answer, and Challenge with `403 kind_not_enabled`.
    HttpRouter.add(
      "POST",
      `${COMPANY_WORK_DOOR_PREFIX}/threads/:id/requests/:requestId/allow`,
      withCompanyAdmission(() => door.refuseReservedKind()),
    ),
    HttpRouter.add(
      "POST",
      `${COMPANY_WORK_DOOR_PREFIX}/threads/:id/requests/:requestId/allow-once`,
      withCompanyAdmission(() => door.refuseReservedKind()),
    ),
    HttpRouter.add(
      "POST",
      `${COMPANY_WORK_DOOR_PREFIX}/threads/:id/requests/:requestId/answer`,
      withCompanyAdmission(() => door.refuseReservedKind()),
    ),
    HttpRouter.add(
      "POST",
      `${COMPANY_WORK_DOOR_PREFIX}/threads/:id/requests/:requestId/challenge`,
      withCompanyAdmission(() => door.refuseReservedKind()),
    ),
  );
}

/**
 * Build a raw Node HTTP handler for `CompanyManagedTunnelIngress` (used when `mountDoor: true`).
 * Strictly blocks `/local/*` and `/identity` with 404 even if reached through the tunnel server.
 */
export function makeCompanyDoorRawHandler(door: CompanyDoorServiceShape): CompanyDoorRawHandler {
  const sendJson = (res: NodeHttp.ServerResponse, response: CompanyDoorResponse): void => {
    if (res.writableEnded || res.destroyed) return;
    const encoded = JSON.stringify(response.body);
    if (Buffer.byteLength(encoded, "utf8") > COMPANY_WORK_LIMITS.maxResponseBodyBytes) {
      res.statusCode = 413;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "body_too_large" }));
      return;
    }
    res.statusCode = response.status;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(encoded);
  };

  const readNodeJsonBody = async (
    req: NodeHttp.IncomingMessage,
  ): Promise<
    | { readonly ok: true; readonly parsed: unknown }
    | { readonly ok: false; readonly code: CompanyWorkDoorRefusalCode }
  > => {
    const contentLength = req.headers["content-length"];
    if (contentLength !== undefined) {
      const numeric = Number(contentLength);
      if (Number.isFinite(numeric) && numeric > COMPANY_WORK_LIMITS.maxRequestBodyBytes) {
        return { ok: false, code: "body_too_large" };
      }
    }
    const chunks: Array<Buffer> = [];
    let total = 0;
    // Exiting the default async iterator destroys the socket before Node can send 413.
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      total += buf.byteLength;
      if (total > COMPANY_WORK_LIMITS.maxRequestBodyBytes) {
        return { ok: false, code: "body_too_large" };
      }
      chunks.push(buf);
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    if (raw.trim().length === 0) return { ok: true, parsed: {} };
    const parsed = safeJsonParse(raw);
    return parsed.ok ? { ok: true, parsed: parsed.value } : { ok: false, code: "bad_signature" };
  };

  return async (req, res, pathname) => {
    try {
      if (isCompanyLoopbackOnlyPath(pathname)) {
        if (res.writableEnded || res.destroyed) return;
        res.statusCode = 404;
        res.setHeader("content-type", "text/plain; charset=utf-8");
        res.end("Not Found");
        return;
      }
      if (!hasValidCompanyContractHeader(req.headers[COMPANY_WORK_CONTRACT_HEADER])) {
        sendJson(res, {
          status: COMPANY_WORK_DOOR_REFUSAL_STATUS.contract_unsupported,
          body: { error: "contract_unsupported" },
        });
        return;
      }
      const assertion = extractCompanyAssertion(req.headers.authorization);
      if (assertion === null) {
        sendJson(res, {
          status: COMPANY_WORK_DOOR_REFUSAL_STATUS.authority_changed,
          body: { error: "authority_changed" },
        });
        return;
      }

      const admittedOutcome = await Effect.runPromise(door.admit({ assertion }));
      if (!admittedOutcome.ok) {
        sendJson(res, { status: admittedOutcome.status, body: { error: admittedOutcome.code } });
        return;
      }
      const admitted = admittedOutcome.admitted;
      const method = (req.method ?? "GET").toUpperCase();
      const { searchParams } = parseUrlParts(req.url ?? pathname);

      if (method === "GET" && pathname === `${COMPANY_WORK_DOOR_PREFIX}/status`) {
        sendJson(res, await Effect.runPromise(door.getStatus(admitted)));
        return;
      }
      if (method === "GET" && pathname === `${COMPANY_WORK_DOOR_PREFIX}/threads`) {
        const extraQueryKeys: Array<string> = [];
        for (const key of searchParams.keys()) {
          if (key !== "group" && key !== "cursor") extraQueryKeys.push(key);
        }
        sendJson(
          res,
          await Effect.runPromise(
            door.listThreads({
              admitted,
              group: searchParams.get("group"),
              cursor: searchParams.get("cursor"),
              extraQueryKeys,
            }),
          ),
        );
        return;
      }

      const rel = pathname.slice(`${COMPANY_WORK_DOOR_PREFIX}/`.length);
      const parts = rel.split("/");

      if (parts[0] === "threads" && parts.length === 2 && method === "GET") {
        sendJson(
          res,
          await Effect.runPromise(
            door.getThreadDetail({ admitted, threadId: decodeParam(parts[1]) }),
          ),
        );
        return;
      }
      if (
        parts[0] === "threads" &&
        parts.length === 3 &&
        parts[2] === "history" &&
        method === "GET"
      ) {
        sendJson(
          res,
          await Effect.runPromise(
            door.getThreadHistory({
              admitted,
              threadId: decodeParam(parts[1]),
              cursor: searchParams.get("cursor"),
            }),
          ),
        );
        return;
      }
      if (
        parts[0] === "threads" &&
        parts.length === 3 &&
        parts[2] === "events" &&
        method === "GET"
      ) {
        const waitRaw = searchParams.get("wait");
        let waitSeconds = 0;
        if (waitRaw !== null) {
          if (!/^[0-9]{1,2}$/u.test(waitRaw)) {
            sendJson(res, { status: 400, body: { error: "bad_signature" } });
            return;
          }
          waitSeconds = Number(waitRaw);
          if (
            !Number.isInteger(waitSeconds) ||
            waitSeconds < 0 ||
            waitSeconds > COMPANY_WORK_LIMITS.eventsWaitMaxSeconds
          ) {
            sendJson(res, { status: 400, body: { error: "bad_signature" } });
            return;
          }
        }
        // A drained IncomingMessage also emits close while its response is still live.
        if (res.writableEnded || res.destroyed || (req.destroyed && !req.complete)) return;
        const ac = new AbortController();
        const onRequestClose = () => {
          if (!req.complete) ac.abort();
        };
        const onResponseClose = () => ac.abort();
        req.on("close", onRequestClose);
        res.on("close", onResponseClose);
        try {
          const response = await Effect.runPromise(
            door.pollThreadEvents({
              admitted,
              threadId: decodeParam(parts[1]),
              after: searchParams.get("after"),
              waitSeconds,
            }),
            { signal: ac.signal },
          );
          if (!ac.signal.aborted) sendJson(res, response);
        } catch (error) {
          if (!ac.signal.aborted) {
            await Effect.runPromise(
              Effect.logWarning("Company Door tunnel /events handler failed", { pathname, error }),
            );
            sendJson(res, { status: 500, body: { error: "internal_error" } });
          }
        } finally {
          req.off("close", onRequestClose);
          res.off("close", onResponseClose);
        }
        return;
      }
      if (
        parts[0] === "threads" &&
        parts.length === 5 &&
        parts[2] === "turns" &&
        parts[4] === "diff" &&
        method === "GET"
      ) {
        sendJson(
          res,
          await Effect.runPromise(
            door.getTurnDiff({
              admitted,
              threadId: decodeParam(parts[1]),
              ordinalRaw: decodeParam(parts[3]),
            }),
          ),
        );
        return;
      }
      if (
        parts[0] === "threads" &&
        parts.length === 3 &&
        parts[2] === "reply" &&
        method === "POST"
      ) {
        const body = await readNodeJsonBody(req);
        if (!body.ok) {
          sendJson(res, {
            status: COMPANY_WORK_DOOR_REFUSAL_STATUS[body.code],
            body: { error: body.code },
          });
          return;
        }
        sendJson(
          res,
          await Effect.runPromise(
            door.postReply({ admitted, threadId: decodeParam(parts[1]), body: body.parsed }),
          ),
        );
        return;
      }
      if (
        parts[0] === "threads" &&
        parts.length === 3 &&
        parts[2] === "stop" &&
        method === "POST"
      ) {
        const body = await readNodeJsonBody(req);
        if (!body.ok) {
          sendJson(res, {
            status: COMPANY_WORK_DOOR_REFUSAL_STATUS[body.code],
            body: { error: body.code },
          });
          return;
        }
        sendJson(
          res,
          await Effect.runPromise(
            door.postStop({ admitted, threadId: decodeParam(parts[1]), body: body.parsed }),
          ),
        );
        return;
      }
      if (
        parts[0] === "threads" &&
        parts.length === 5 &&
        parts[2] === "requests" &&
        method === "POST"
      ) {
        const actionSegment = parts[4];
        if (
          actionSegment === "allow" ||
          actionSegment === "allow-once" ||
          actionSegment === "answer" ||
          actionSegment === "challenge"
        ) {
          sendJson(res, await Effect.runPromise(door.refuseReservedKind()));
          return;
        }
        if (actionSegment === "deny" || actionSegment === "decision") {
          const body = await readNodeJsonBody(req);
          if (!body.ok) {
            sendJson(res, {
              status: COMPANY_WORK_DOOR_REFUSAL_STATUS[body.code],
              body: { error: body.code },
            });
            return;
          }
          sendJson(
            res,
            await Effect.runPromise(
              door.postDeny({
                admitted,
                threadId: decodeParam(parts[1]),
                requestId: decodeParam(parts[3]),
                body: body.parsed,
              }),
            ),
          );
          return;
        }
      }

      sendJson(res, { status: 404, body: { error: "not_available" } });
    } catch (error) {
      await Effect.runPromise(
        Effect.logWarning("Company Door tunnel handler failed", { pathname, error }),
      );
      sendJson(res, { status: 500, body: { error: "internal_error" } });
    }
  };
}

/**
 * Production Company Door & loopback host-control layer.
 * Mounts only `/local/*` + `/identity` when `mountDoor: false`, and full external routes when `true`.
 */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const companyMode = yield* CompanyMode;
    if (!companyMode.isCompanyMode || companyMode.active === null) {
      return Layer.empty;
    }
    const active = companyMode.active;
    const mountDoor = isCompanyDoorMounted(active);

    const connector = makeCompanyConnectorClient({
      connectorUrl: mountDoor ? active.connectorUrl : undefined,
      connectorToken: active.connectorToken,
    });
    const companyStore = yield* CompanyDoorStore;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    const commandReceipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const sql = yield* SqlClient.SqlClient;
    const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
    const environmentSigningKey = yield* makeCompanySigningKey;
    const checkpointDiffQueryOpt = yield* Effect.serviceOption(
      CheckpointDiffQuery.CheckpointDiffQuery,
    );

    const turnDiffProvider = Option.isSome(checkpointDiffQueryOpt)
      ? {
          getTurnDiff: ({
            threadId,
            ordinal,
          }: {
            readonly threadId: Parameters<
              CheckpointDiffQuery.CheckpointDiffQuery["Service"]["getTurnDiff"]
            >[0]["threadId"];
            readonly ordinal: number;
          }) =>
            checkpointDiffQueryOpt.value
              .getTurnDiff({
                threadId,
                fromTurnCount: Math.max(0, ordinal - 1),
                toTurnCount: ordinal,
              })
              .pipe(
                Effect.map((result) => ({ diffText: result.diff })),
                Effect.orElseSucceed(() => null),
              ),
        }
      : undefined;

    const door = yield* makeCompanyDoorService({
      active,
      connector,
      companyStore,
      threadManagement,
      orchestrator,
      projectionStore,
      projectStore,
      commandReceipts,
      eventSink,
      applicationEvents,
      serverSettings,
      sql,
      serverEnvironment,
      environmentSigningKey,
      ...(turnDiffProvider !== undefined ? { turnDiffProvider } : {}),
    });

    const localRoutes = makeCompanyLocalRoutesLayer({
      door,
      connectorToken: active.connectorToken,
    });

    if (!mountDoor) {
      return localRoutes;
    }

    const tunnelRegistryOpt = yield* Effect.serviceOption(CompanyDoorTunnelHandlerRegistry);
    const registerTunnelHandler = Option.isSome(tunnelRegistryOpt)
      ? Layer.effectDiscard(
          Effect.acquireRelease(
            Effect.sync(() => {
              tunnelRegistryOpt.value.setHandler(makeCompanyDoorRawHandler(door));
            }),
            () =>
              Effect.sync(() => {
                tunnelRegistryOpt.value.setHandler(null);
              }),
          ),
        )
      : Layer.empty;

    return Layer.mergeAll(
      localRoutes,
      makeCompanyDoorRoutesLayer({ door }),
      registerTunnelHandler,
      Layer.succeed(CompanyDoorService, door),
    );
  }),
);
