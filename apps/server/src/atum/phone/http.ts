// @effect-diagnostics-next-line nodeBuiltinImport:off -- Constant-time connector bearer verification on Desktop local routes.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentKeys from "../../cloud/environmentKeys.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as AtumConnectorConfig from "../../mcp/toolkits/atum/config.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as OrchestrationEventStore from "../../persistence/OrchestrationEventStore.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { makeDesktopConnectorClient } from "./connectorClient.ts";
import { PhoneOwnerSessionRegistry } from "./ownerSessionRegistry.ts";
import {
  makePhoneDoorService,
  PhoneDoorService,
  type PhoneDoorResponse,
  type PhoneDoorServiceShape,
} from "./phoneDoorService.ts";
import { PhoneDoorStore } from "./phoneStore.ts";
import {
  isPhoneDoorEnvEnabled,
  PHONE_DOOR_REFUSAL_STATUS,
  WORK_PHONE_AUTH_SCHEME,
  WORK_PHONE_CONTRACT_HEADER,
  WORK_PHONE_CONTRACT_VERSION,
  WORK_PHONE_DOOR_PREFIX,
  WORK_PHONE_LIMITS,
  type PhoneDoorRefusalCode,
} from "./protocol.ts";

const NO_STORE_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} as const;

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

const FORWARDED_HEADERS = [
  "forwarded",
  "x-forwarded-host",
  "x-forwarded-for",
  "x-forwarded-proto",
] as const;

function jsonDoorResponse(response: PhoneDoorResponse): HttpServerResponse.HttpServerResponse {
  const encoded = JSON.stringify(response.body);
  if (Buffer.byteLength(encoded, "utf8") > WORK_PHONE_LIMITS.maxResponseBodyBytes) {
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

function refusalResponse(code: PhoneDoorRefusalCode): HttpServerResponse.HttpServerResponse {
  return jsonDoorResponse({
    status: PHONE_DOOR_REFUSAL_STATUS[code],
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

function isDirectLoopbackLocalRequest(request: HttpServerRequest.HttpServerRequest): boolean {
  for (const header of FORWARDED_HEADERS) {
    const val = request.headers[header];
    if (val !== undefined && String(val).trim().length > 0) {
      return false;
    }
  }
  const sourceSocket = (
    request.source as { readonly socket?: { readonly remoteAddress?: string } } | undefined
  )?.socket;
  const rawRemote = Option.getOrUndefined(request.remoteAddress) ?? sourceSocket?.remoteAddress;
  if (typeof rawRemote !== "string" || !LOOPBACK_ADDRESSES.has(rawRemote)) {
    return false;
  }
  return true;
}

function hasValidConnectorBearer(
  request: HttpServerRequest.HttpServerRequest,
  expectedToken: string | undefined,
): boolean {
  if (!expectedToken || expectedToken.length === 0) return false;
  const authHeader = request.headers.authorization;
  if (typeof authHeader !== "string") return false;
  const actual = Buffer.from(authHeader, "utf8");
  const expected = Buffer.from(`Bearer ${expectedToken}`, "utf8");
  return actual.length === expected.length && NodeCrypto.timingSafeEqual(actual, expected);
}

function extractPhoneAssertion(request: HttpServerRequest.HttpServerRequest): string | null {
  const auth = request.headers.authorization;
  if (typeof auth !== "string") return null;
  const prefix = `${WORK_PHONE_AUTH_SCHEME} `;
  if (!auth.startsWith(prefix)) return null;
  const token = auth.slice(prefix.length).trim();
  return token.length > 0 ? token : null;
}

function hasValidContractHeader(request: HttpServerRequest.HttpServerRequest): boolean {
  const header = request.headers[WORK_PHONE_CONTRACT_HEADER];
  return typeof header === "string" && header.trim() === WORK_PHONE_CONTRACT_VERSION;
}

function parsePathnameAndQuery(request: HttpServerRequest.HttpServerRequest): {
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
} {
  try {
    const parsed = new URL(request.url, "http://127.0.0.1");
    return { pathname: parsed.pathname, searchParams: parsed.searchParams };
  } catch {
    return { pathname: request.url.split("?", 1)[0] ?? "/", searchParams: new URLSearchParams() };
  }
}

/**
 * Extract the exact raw JSON value substring for a top-level object property (e.g. `"answers"`),
 * preserving exact bytes sent by the phone for `answersSha256` verification (§9.5).
 */
export function extractRawTopLevelJsonField(
  rawJson: string,
  targetKey: string,
): string | undefined {
  let i = 0;
  const len = rawJson.length;
  const skipWs = () => {
    while (i < len) {
      const ch = rawJson.charCodeAt(i);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) i += 1;
      else break;
    }
  };
  const scanString = (): string | null => {
    if (rawJson[i] !== '"') return null;
    const start = i;
    i += 1;
    while (i < len) {
      const ch = rawJson[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i += 1;
        return rawJson.slice(start, i);
      }
      i += 1;
    }
    return null;
  };
  const scanValueEnd = (): boolean => {
    skipWs();
    if (i >= len) return false;
    const ch = rawJson[i];
    if (ch === '"') return scanString() !== null;
    if (ch === "{" || ch === "[") {
      const open = ch;
      const close = open === "{" ? "}" : "]";
      let depth = 0;
      while (i < len) {
        const c = rawJson[i];
        if (c === '"') {
          if (scanString() === null) return false;
          continue;
        }
        if (c === open) depth += 1;
        else if (c === close) {
          depth -= 1;
          i += 1;
          if (depth === 0) return true;
          continue;
        }
        i += 1;
      }
      return false;
    }
    while (i < len) {
      const c = rawJson[i];
      if (
        c === "," ||
        c === "}" ||
        c === "]" ||
        c === " " ||
        c === "\t" ||
        c === "\n" ||
        c === "\r"
      ) {
        return true;
      }
      i += 1;
    }
    return true;
  };

  // Scan the whole top-level object: a duplicated target key is ambiguous (JSON.parse keeps the
  // last value while the signed digest could cover the first), so it yields no raw bytes at all.
  let found: string | undefined;
  skipWs();
  if (rawJson[i] !== "{") return undefined;
  i += 1;
  while (i < len) {
    skipWs();
    if (rawJson[i] === "}") return found;
    const rawKey = scanString();
    if (rawKey === null) return undefined;
    const decoded = safeJsonParse(rawKey);
    if (!decoded.ok || typeof decoded.value !== "string") return undefined;
    skipWs();
    if (rawJson[i] !== ":") return undefined;
    i += 1;
    skipWs();
    const valueStart = i;
    if (!scanValueEnd()) return undefined;
    const valueEnd = i;
    if (decoded.value === targetKey) {
      if (found !== undefined) return undefined;
      found = rawJson.slice(valueStart, valueEnd);
    }
    skipWs();
    if (rawJson[i] === ",") {
      i += 1;
      continue;
    }
    if (rawJson[i] === "}") return found;
    return undefined;
  }
  return undefined;
}

const readBoundedRequestBody = Effect.fn("phoneDoorHttp.readBoundedRequestBody")(function* (
  request: HttpServerRequest.HttpServerRequest,
  maxBytes: number = WORK_PHONE_LIMITS.maxRequestBodyBytes,
) {
  const contentLength = request.headers["content-length"];
  if (contentLength !== undefined) {
    const numeric = Number(contentLength);
    if (Number.isFinite(numeric) && numeric > maxBytes) {
      return { ok: false as const, code: "body_too_large" as const };
    }
  }
  const collected = yield* request.stream.pipe(
    Stream.runFold(
      () => ({ chunks: [] as Array<Uint8Array>, total: 0, overflow: false }),
      (acc, chunk) => {
        if (acc.overflow) return acc;
        const nextTotal = acc.total + chunk.byteLength;
        if (nextTotal > maxBytes) {
          return { chunks: [], total: nextTotal, overflow: true };
        }
        acc.chunks.push(chunk);
        return { chunks: acc.chunks, total: nextTotal, overflow: false };
      },
    ),
    Effect.orElseSucceed(() => ({ chunks: [] as Array<Uint8Array>, total: 0, overflow: false })),
  );
  if (collected.overflow) {
    return { ok: false as const, code: "body_too_large" as const };
  }
  const rawText = Buffer.concat(collected.chunks).toString("utf8");
  if (rawText.trim().length === 0) {
    return { ok: true as const, rawText, parsed: {} as unknown };
  }
  const parsed = safeJsonParse(rawText);
  return parsed.ok
    ? { ok: true as const, rawText, parsed: parsed.value }
    : { ok: false as const, code: "bad_signature" as const };
});

export interface PhoneDoorRoutesOptions {
  readonly door: PhoneDoorServiceShape;
  readonly connectorToken: string | undefined;
}

/**
 * Isolated HTTP router layer mounting `/atum/phone/v1/*` (§6.5, §9.1).
 * NEVER registered in EnvironmentAuth and NEVER calls `requireEnvironmentScope`.
 */
export function makePhoneDoorRoutesLayer(options: PhoneDoorRoutesOptions) {
  const { door, connectorToken } = options;

  const withPhoneAdmission = Effect.fn("phoneDoorHttp.withPhoneAdmission")(function* <R>(
    handler: (ctx: {
      readonly request: HttpServerRequest.HttpServerRequest;
      readonly pathname: string;
      readonly searchParams: URLSearchParams;
      readonly admitted: Extract<
        Effect.Success<ReturnType<PhoneDoorServiceShape["admit"]>>,
        { readonly ok: true }
      >["admitted"];
    }) => Effect.Effect<PhoneDoorResponse, never, R>,
  ) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (!hasValidContractHeader(request)) {
      return refusalResponse("contract_unsupported");
    }
    const assertion = extractPhoneAssertion(request);
    if (assertion === null) {
      return refusalResponse("grant_revoked");
    }
    const { pathname, searchParams } = parsePathnameAndQuery(request);
    const outcome = yield* door.admit({
      assertion,
      method: request.method,
      path: pathname,
    });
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

  const withLocalDesktopAuth = Effect.fn("phoneDoorHttp.withLocalDesktopAuth")(function* <R>(
    handler: (ctx: {
      readonly request: HttpServerRequest.HttpServerRequest;
      readonly searchParams: URLSearchParams;
    }) => Effect.Effect<PhoneDoorResponse, never, R>,
  ) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    // Refuse non-loopback or proxied/forwarded requests (§6.5).
    if (!isDirectLoopbackLocalRequest(request)) {
      return refusalResponse("not_available");
    }
    if (!hasValidConnectorBearer(request, connectorToken)) {
      return jsonDoorResponse({ status: 401, body: { error: "unauthorized" } });
    }
    const { searchParams } = parsePathnameAndQuery(request);
    const response = yield* handler({ request, searchParams });
    return jsonDoorResponse(response);
  });

  const decodeParam = (raw: string | undefined): string => {
    if (raw === undefined) return "";
    try {
      return decodeURIComponent(raw);
    } catch {
      return "";
    }
  };

  return Layer.mergeAll(
    HttpRouter.add(
      "GET",
      `${WORK_PHONE_DOOR_PREFIX}/local/identity`,
      withLocalDesktopAuth(() => door.getLocalIdentity()),
    ),
    HttpRouter.add(
      "POST",
      `${WORK_PHONE_DOOR_PREFIX}/local/countersign`,
      withLocalDesktopAuth(({ request }) =>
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
      `${WORK_PHONE_DOOR_PREFIX}/local/owner-session`,
      withLocalDesktopAuth(({ request }) =>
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
          return yield* door.postLocalOwnerSession(body.parsed);
        }),
      ),
    ),
    HttpRouter.add(
      "DELETE",
      `${WORK_PHONE_DOOR_PREFIX}/local/owner-session`,
      withLocalDesktopAuth(({ request, searchParams }) =>
        Effect.gen(function* () {
          const body = yield* readBoundedRequestBody(request);
          const bodyRecord =
            body.ok && body.parsed !== null && typeof body.parsed === "object"
              ? (body.parsed as Record<string, unknown>)
              : {};
          const sessionId =
            searchParams.get("sessionId") ??
            (typeof bodyRecord.sessionId === "string" ? bodyRecord.sessionId : undefined);
          const childId =
            searchParams.get("childId") ??
            (typeof bodyRecord.childId === "string" ? bodyRecord.childId : undefined);
          return yield* door.deleteLocalOwnerSession({
            ...(sessionId !== undefined ? { sessionId } : {}),
            ...(childId !== undefined ? { childId } : {}),
          });
        }),
      ),
    ),

    HttpRouter.add(
      "GET",
      `${WORK_PHONE_DOOR_PREFIX}/status`,
      withPhoneAdmission(({ admitted }) => door.getStatus(admitted)),
    ),
    HttpRouter.add(
      "GET",
      `${WORK_PHONE_DOOR_PREFIX}/threads`,
      withPhoneAdmission(({ admitted, searchParams }) =>
        door.listThreads({
          admitted,
          group: searchParams.get("group"),
          cursor: searchParams.get("cursor"),
        }),
      ),
    ),
    HttpRouter.add(
      "GET",
      `${WORK_PHONE_DOOR_PREFIX}/threads/:id`,
      withPhoneAdmission(({ admitted }) =>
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
      `${WORK_PHONE_DOOR_PREFIX}/threads/:id/history`,
      withPhoneAdmission(({ admitted, searchParams }) =>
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
      `${WORK_PHONE_DOOR_PREFIX}/threads/:id/events`,
      withPhoneAdmission(({ admitted, searchParams }) =>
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
              waitSeconds > WORK_PHONE_LIMITS.eventsMaxWaitSeconds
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
      "POST",
      `${WORK_PHONE_DOOR_PREFIX}/threads/:id/reply`,
      withPhoneAdmission(({ admitted, request }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          const body = yield* readBoundedRequestBody(request);
          if (!body.ok) {
            return {
              status: PHONE_DOOR_REFUSAL_STATUS[body.code],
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
      `${WORK_PHONE_DOOR_PREFIX}/threads/:id/requests/:requestId/answer`,
      withPhoneAdmission(({ admitted, request }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          const body = yield* readBoundedRequestBody(request);
          if (!body.ok) {
            return {
              status: PHONE_DOOR_REFUSAL_STATUS[body.code],
              body: { error: body.code },
            };
          }
          const rawAnswersJson = extractRawTopLevelJsonField(body.rawText, "answers");
          return yield* door.postQuestionAnswer({
            admitted,
            threadId: decodeParam(params.id),
            requestId: decodeParam(params.requestId),
            body: body.parsed,
            ...(rawAnswersJson !== undefined ? { rawAnswersJson } : {}),
          });
        }),
      ),
    ),
    HttpRouter.add(
      "POST",
      `${WORK_PHONE_DOOR_PREFIX}/threads/:id/requests/:requestId/challenge`,
      withPhoneAdmission(({ admitted }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          return yield* door.postApprovalChallenge({
            admitted,
            threadId: decodeParam(params.id),
            requestId: decodeParam(params.requestId),
          });
        }),
      ),
    ),
    HttpRouter.add(
      "POST",
      `${WORK_PHONE_DOOR_PREFIX}/threads/:id/requests/:requestId/decision`,
      withPhoneAdmission(({ admitted, request }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          const body = yield* readBoundedRequestBody(request);
          if (!body.ok) {
            return {
              status: PHONE_DOOR_REFUSAL_STATUS[body.code],
              body: { error: body.code },
            };
          }
          return yield* door.postApprovalDecision({
            admitted,
            threadId: decodeParam(params.id),
            requestId: decodeParam(params.requestId),
            body: body.parsed,
          });
        }),
      ),
    ),
  );
}

/**
 * Production default-OFF phone door mount (§6.5, §12):
 * Mounted ONLY when Desktop passed `ATUM_WORK_PHONE_DOOR=1` AND no managed policy applies.
 * When OFF or under a managed policy, returns `Layer.empty`: ZERO routes mounted, ZERO polling!
 */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const policy = yield* ManagedPolicy.ManagedPolicy;
    if (!isPhoneDoorEnvEnabled() || policy.document !== undefined) {
      return Layer.empty;
    }

    const connector = makeDesktopConnectorClient({
      connectorUrl: AtumConnectorConfig.toolsEndpoint ?? AtumConnectorConfig.endpoint,
      connectorToken: AtumConnectorConfig.token,
    });
    const phoneStore = yield* PhoneDoorStore;
    const ownerSessions = yield* PhoneOwnerSessionRegistry;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    const commandReceipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const sql = yield* SqlClient.SqlClient;
    const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
    const environmentSigningKey = yield* EnvironmentKeys.EnvironmentSigningKey;

    const door = yield* makePhoneDoorService({
      connector,
      phoneStore,
      ownerSessions,
      threadManagement,
      orchestrator,
      projectionStore,
      projectStore,
      commandReceipts,
      eventSink,
      applicationEvents,
      serverSettings,
      managedFolders,
      sql,
      serverEnvironment,
      environmentSigningKey,
    });

    return makePhoneDoorRoutesLayer({
      door,
      connectorToken: AtumConnectorConfig.token,
    }).pipe(Layer.merge(Layer.succeed(PhoneDoorService, door)));
  }),
);
