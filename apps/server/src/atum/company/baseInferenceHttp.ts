/**
 * Authenticated HTTP routes (`atum.company-base-mac/1`, `/atum/company-base/v1/*`) for Slice S3.
 * Opt-in only (`ATUM_COMPANY_BASE_MAC_ENABLED=1` outside 0646 Company Mode); leaves 0592/0646 untouched.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Constant-time bearer checks and isolated device UUID fallback.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Disjoint sibling directory derivation for isolated Company Base state.
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as AtumConnectorConfig from "../../mcp/toolkits/atum/config.ts";
import {
  isCompanyBaseInferenceProvider,
  type CompanyBaseInferenceProvider,
} from "./baseInferenceProfile.ts";
import {
  assertCompanyBaseSecretFree,
  COMPANY_BASE_MAC_CONTRACT,
  COMPANY_BASE_MAC_CONTRACT_HEADER,
  COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
  COMPANY_BASE_MAC_LIMITS,
  COMPANY_BASE_MAC_LOCAL_PREFIX,
  COMPANY_BASE_MAC_REFUSAL_STATUS,
  COMPANY_BASE_MAC_ROUTE_PREFIX,
  CompanyBaseInferenceService,
  type CompanyBaseInferenceServiceShape,
  type CompanyBaseMacRefusalCode,
  type CompanyBaseServiceResponse,
  isBaseInferenceServiceProfileError,
  isValidCompanyBaseHex64,
  isValidCompanyBaseUuid,
  makeCompanyBaseInferenceService,
} from "./baseInferenceService.ts";
import { CompanyMode } from "./companyMode.ts";
import { isRequestViaManagedOrRemoteOrigin } from "./companyRemoteSurface.ts";

export const COMPANY_BASE_MAC_ENV_KEYS = {
  enabled: "ATUM_COMPANY_BASE_MAC_ENABLED",
  stateDir: "ATUM_COMPANY_BASE_MAC_STATE_DIR",
  deviceServiceId: "ATUM_COMPANY_BASE_MAC_DEVICE_SERVICE_ID",
  endpoint: "ATUM_COMPANY_BASE_MAC_ENDPOINT",
  allowedEndpointSuffixes: "ATUM_COMPANY_BASE_MAC_ENDPOINT_SUFFIXES",
  localToken: "ATUM_COMPANY_BASE_MAC_LOCAL_TOKEN",
  brokerToken: "ATUM_COMPANY_BASE_MAC_BROKER_TOKEN",
} as const;

const NO_STORE_HEADERS = {
  "cache-control": "no-store",
  pragma: "no-cache",
  "x-content-type-options": "nosniff",
} as const;

const REFUSED_SMUGGLED_HEADERS = [
  "cookie",
  "x-atum-principal",
  "x-atum-controller",
  "x-atum-executor",
] as const;

const PROVISION_BODY_KEYS: ReadonlySet<string> = new Set([
  "endpoint",
  "deviceServiceId",
  "epoch",
  "brokerCredential",
]);

const COUNTERSIGN_BODY_KEYS: ReadonlySet<string> = new Set(["digestSha256"]);

const SIGN_IN_BODY_KEYS: ReadonlySet<string> = new Set([
  "provider",
  "accountId",
  "rawCredentialPayload",
  "expiresAtMs",
  "signedInAtMs",
  "verifiedAtMs",
  "epoch",
  "endpoint",
  "deviceServiceId",
  "brokerCredential",
]);

const LOCAL_REVOKE_BODY_KEYS: ReadonlySet<string> = new Set(["newEpoch", "reason"]);

const BROKER_REVOKE_BODY_KEYS: ReadonlySet<string> = new Set([
  "contract",
  "companyId",
  "newEpoch",
  "reason",
]);

export function isCompanyBaseMacEnabledEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const raw = env[COMPANY_BASE_MAC_ENV_KEYS.enabled]?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

function parseAllowedSuffixesEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): readonly string[] | undefined {
  const raw = env[COMPANY_BASE_MAC_ENV_KEYS.allowedEndpointSuffixes];
  if (!raw || raw.trim().length === 0) return undefined;
  const parsed = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.startsWith(".") && s.length > 2 && !s.includes(".."));
  return parsed.length > 0 ? parsed : undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOnlyAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(obj).every((key) => allowed.has(key));
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, "utf8");
  const rightBuf = Buffer.from(right, "utf8");
  return leftBuf.length === rightBuf.length && NodeCrypto.timingSafeEqual(leftBuf, rightBuf);
}

function extractBearerToken(authHeader: string | string[] | undefined): string | null {
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (typeof raw !== "string") return null;
  const match = /^Bearer ([^\s]+)$/u.exec(raw);
  const token = match?.[1];
  if (!token || token.length === 0 || token.length > 16_384) return null;
  return token;
}

function hasValidContractHeader(header: string | string[] | undefined): boolean {
  const raw = Array.isArray(header) ? header[0] : header;
  return typeof raw === "string" && raw.trim() === COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE;
}

function hasRefusedSmuggledHeader(
  headers: Readonly<Record<string, string | string[] | undefined>>,
): boolean {
  return REFUSED_SMUGGLED_HEADERS.some((header) => headers[header] !== undefined);
}

function isJsonContentType(header: string | string[] | undefined): boolean {
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== "string") return false;
  return raw.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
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

function decodeParam(raw: string | undefined): string {
  if (raw === undefined) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
}

function jsonResponse(response: CompanyBaseServiceResponse): HttpServerResponse.HttpServerResponse {
  try {
    assertCompanyBaseSecretFree(response.body);
  } catch {
    return HttpServerResponse.text(JSON.stringify({ ok: false, error: "authority_unavailable" }), {
      status: 503,
      contentType: "application/json",
      headers: NO_STORE_HEADERS,
    });
  }
  const encoded = JSON.stringify(response.body);
  if (Buffer.byteLength(encoded, "utf8") > COMPANY_BASE_MAC_LIMITS.maxResponseBodyBytes) {
    return HttpServerResponse.text(JSON.stringify({ ok: false, error: "body_too_large" }), {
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

function refusalHttpResponse(
  code: CompanyBaseMacRefusalCode,
  extra?: Readonly<Record<string, unknown>>,
): HttpServerResponse.HttpServerResponse {
  return jsonResponse({
    status: COMPANY_BASE_MAC_REFUSAL_STATUS[code],
    body: { ok: false, error: code, ...extra },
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

function readCompanyBaseMacRuntimeConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  return {
    enabled: isCompanyBaseMacEnabledEnv(env),
    stateDir: env[COMPANY_BASE_MAC_ENV_KEYS.stateDir]?.trim() || undefined,
    deviceServiceId: env[COMPANY_BASE_MAC_ENV_KEYS.deviceServiceId]?.trim() || undefined,
    endpoint: env[COMPANY_BASE_MAC_ENV_KEYS.endpoint]?.trim() || undefined,
    allowedEndpointSuffixes: parseAllowedSuffixesEnv(env),
    localToken: env[COMPANY_BASE_MAC_ENV_KEYS.localToken]?.trim() || AtumConnectorConfig.token,
    brokerToken: env[COMPANY_BASE_MAC_ENV_KEYS.brokerToken]?.trim() || undefined,
  };
}

function provisionEnvironmentHttpResponse(
  service: CompanyBaseInferenceServiceShape,
  input: Parameters<CompanyBaseInferenceServiceShape["provisionEnvironment"]>[0],
): CompanyBaseServiceResponse {
  try {
    const { environment } = service.provisionEnvironment(input);
    return {
      status: 200,
      body: {
        ok: true,
        contract: COMPANY_BASE_MAC_CONTRACT,
        environment,
      },
    };
  } catch (error) {
    if (isBaseInferenceServiceProfileError(error)) {
      const code: CompanyBaseMacRefusalCode =
        error.code === "epoch_mismatch"
          ? "epoch_conflict"
          : error.reason.includes("Endpoint")
            ? "invalid_endpoint"
            : "invalid_request";
      return { status: COMPANY_BASE_MAC_REFUSAL_STATUS[code], body: { ok: false, error: code } };
    }
    return { status: 503, body: { ok: false, error: "unavailable" } };
  }
}

function mapSignInFailureResponse(error: unknown): CompanyBaseServiceResponse {
  if (isBaseInferenceServiceProfileError(error)) {
    const code: CompanyBaseMacRefusalCode =
      error.code === "personal_credential_reused_in_company_path" ||
      error.code === "company_credential_reused_in_personal_path" ||
      error.code === "path_overlap_with_personal"
        ? "authority_denied"
        : error.code === "expired_signin"
          ? "invalid_expiry"
          : error.code === "epoch_mismatch"
            ? "epoch_conflict"
            : "invalid_request";
    return {
      status: COMPANY_BASE_MAC_REFUSAL_STATUS[code],
      body: { ok: false, error: code, reason: error.code },
    };
  }
  return {
    status: 503,
    body: { ok: false, error: "unavailable" },
  };
}

const readBoundedJsonBody = Effect.fn("baseInferenceHttp.readBoundedJsonBody")(function* (
  request: HttpServerRequest.HttpServerRequest,
  maxBytes: number = COMPANY_BASE_MAC_LIMITS.maxRequestBodyBytes,
) {
  if (!isJsonContentType(request.headers["content-type"])) {
    return { ok: false as const, code: "invalid_request" as const };
  }
  const contentLength = request.headers["content-length"];
  if (contentLength !== undefined) {
    const numeric = Number(contentLength);
    if (!Number.isFinite(numeric) || numeric < 0 || numeric > maxBytes) {
      return {
        ok: false as const,
        code: numeric > maxBytes ? ("body_too_large" as const) : ("invalid_request" as const),
      };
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
    return { ok: false as const, code: "invalid_request" as const };
  }
  const parsed = safeJsonParse(rawText);
  return parsed.ok
    ? { ok: true as const, value: parsed.value }
    : { ok: false as const, code: "invalid_request" as const };
});

export interface CompanyBaseLocalRoutesOptions {
  readonly service: CompanyBaseInferenceServiceShape;
  readonly localToken: string | undefined;
}

/**
 * Loopback-only Desktop control routes (`/atum/company-base/v1/local/*`).
 * Always returns 404 when reached via tunnel, forwarded headers, or non-loopback address.
 */
export function makeCompanyBaseLocalRoutesLayer(options: CompanyBaseLocalRoutesOptions) {
  const { service, localToken } = options;

  const withLoopbackLocalAuth = Effect.fn("baseInferenceHttp.withLoopbackLocalAuth")(function* <R>(
    handler: (ctx: {
      readonly request: HttpServerRequest.HttpServerRequest;
    }) => Effect.Effect<CompanyBaseServiceResponse, never, R>,
  ) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (!isDirectLoopbackRequest(request)) {
      return HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE_HEADERS });
    }
    if (
      hasRefusedSmuggledHeader(
        request.headers as Readonly<Record<string, string | string[] | undefined>>,
      )
    ) {
      return refusalHttpResponse("capability_off");
    }
    if (!hasValidContractHeader(request.headers[COMPANY_BASE_MAC_CONTRACT_HEADER])) {
      return refusalHttpResponse("contract_unsupported");
    }
    const bearer = extractBearerToken(request.headers.authorization);
    if (
      !localToken ||
      localToken.length === 0 ||
      bearer === null ||
      !constantTimeEqual(bearer, localToken)
    ) {
      return refusalHttpResponse("unauthenticated");
    }
    const response = yield* handler({ request });
    return jsonResponse(response);
  });

  return Layer.mergeAll(
    // Read-only lookup for Desktop `resolveEnvironment(companyId, signal)`. Never mutates or provisions.
    HttpRouter.add(
      "GET",
      `${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/:companyId`,
      withLoopbackLocalAuth(() =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          const companyId = decodeParam(params.companyId);
          if (!isValidCompanyBaseUuid(companyId)) {
            return { status: 400, body: { ok: false, error: "invalid" } };
          }
          const environment = service.resolveEnvironment(companyId);
          return {
            status: 200,
            body: {
              ok: true,
              contract: COMPANY_BASE_MAC_CONTRACT,
              environment,
            },
          };
        }),
      ),
    ),
    // Explicit provisioning of isolated 0o700/0o600 layout + persisted environmentId + Ed25519 keypair.
    HttpRouter.add(
      "POST",
      `${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/:companyId/provision`,
      withLoopbackLocalAuth(({ request }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          const companyId = decodeParam(params.companyId);
          if (!isValidCompanyBaseUuid(companyId)) {
            return { status: 400, body: { ok: false, error: "invalid" } };
          }
          const body = yield* readBoundedJsonBody(request);
          if (!body.ok) {
            return {
              status: COMPANY_BASE_MAC_REFUSAL_STATUS[body.code],
              body: { ok: false, error: body.code },
            };
          }
          if (!isPlainObject(body.value) || !hasOnlyAllowedKeys(body.value, PROVISION_BODY_KEYS)) {
            return { status: 400, body: { ok: false, error: "invalid_request" } };
          }
          const raw = body.value;
          if (raw.endpoint !== undefined && typeof raw.endpoint !== "string") {
            return { status: 400, body: { ok: false, error: "invalid_endpoint" } };
          }
          if (raw.deviceServiceId !== undefined && typeof raw.deviceServiceId !== "string") {
            return { status: 400, body: { ok: false, error: "invalid_request" } };
          }
          if (
            raw.epoch !== undefined &&
            (typeof raw.epoch !== "number" || !Number.isSafeInteger(raw.epoch) || raw.epoch < 1)
          ) {
            return { status: 400, body: { ok: false, error: "invalid_request" } };
          }
          if (raw.brokerCredential !== undefined && typeof raw.brokerCredential !== "string") {
            return { status: 400, body: { ok: false, error: "invalid_request" } };
          }
          return provisionEnvironmentHttpResponse(service, {
            companyId,
            ...(raw.endpoint !== undefined ? { endpoint: raw.endpoint } : {}),
            ...(raw.deviceServiceId !== undefined ? { deviceServiceId: raw.deviceServiceId } : {}),
            ...(raw.epoch !== undefined ? { epoch: raw.epoch } : {}),
            ...(raw.brokerCredential !== undefined
              ? { brokerCredential: raw.brokerCredential }
              : {}),
          });
        }),
      ),
    ),
    // Ed25519 countersignature for Desktop `CompanyBaseMacLocalEnvironment.countersign(digestSha256)`.
    HttpRouter.add(
      "POST",
      `${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/:companyId/countersign`,
      withLoopbackLocalAuth(({ request }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          const companyId = decodeParam(params.companyId);
          if (!isValidCompanyBaseUuid(companyId)) {
            return { status: 400, body: { ok: false, error: "invalid" } };
          }
          const body = yield* readBoundedJsonBody(request);
          if (!body.ok) {
            return {
              status: COMPANY_BASE_MAC_REFUSAL_STATUS[body.code],
              body: { ok: false, error: body.code },
            };
          }
          if (
            !isPlainObject(body.value) ||
            !hasOnlyAllowedKeys(body.value, COUNTERSIGN_BODY_KEYS) ||
            !isValidCompanyBaseHex64(body.value.digestSha256)
          ) {
            return { status: 400, body: { ok: false, error: "invalid_request" } };
          }
          const signed = service.countersignDigest(companyId, body.value.digestSha256);
          if (!signed.ok) {
            return { status: signed.status, body: { ok: false, error: signed.error } };
          }
          return {
            status: 200,
            body: {
              ok: true,
              contract: COMPANY_BASE_MAC_CONTRACT,
              environmentId: signed.environmentId,
              environmentKeyPem: signed.environmentKeyPem,
              environmentKeySha256: signed.environmentKeySha256,
              signature: signed.signature,
            },
          };
        }),
      ),
    ),
    // Company-only provider sign-in registration (rejects Personal auth reuse in both directions).
    HttpRouter.add(
      "POST",
      `${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/:companyId/sign-in`,
      withLoopbackLocalAuth(({ request }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          const companyId = decodeParam(params.companyId);
          if (!isValidCompanyBaseUuid(companyId)) {
            return { status: 400, body: { ok: false, error: "invalid" } };
          }
          const body = yield* readBoundedJsonBody(request);
          if (!body.ok) {
            return {
              status: COMPANY_BASE_MAC_REFUSAL_STATUS[body.code],
              body: { ok: false, error: body.code },
            };
          }
          if (!isPlainObject(body.value) || !hasOnlyAllowedKeys(body.value, SIGN_IN_BODY_KEYS)) {
            return { status: 400, body: { ok: false, error: "invalid_request" } };
          }
          const raw = body.value;
          if (
            !isCompanyBaseInferenceProvider(raw.provider) ||
            typeof raw.accountId !== "string" ||
            raw.accountId.trim().length === 0 ||
            typeof raw.rawCredentialPayload !== "string" ||
            raw.rawCredentialPayload.trim().length === 0 ||
            typeof raw.expiresAtMs !== "number" ||
            !Number.isSafeInteger(raw.expiresAtMs) ||
            raw.expiresAtMs <= 0
          ) {
            return { status: 400, body: { ok: false, error: "invalid_request" } };
          }
          const provider: CompanyBaseInferenceProvider = raw.provider;
          return yield* Effect.tryPromise({
            try: () =>
              service.registerCompanySignIn({
                companyId,
                provider,
                accountId: raw.accountId as string,
                rawCredentialPayload: raw.rawCredentialPayload as string,
                expiresAtMs: raw.expiresAtMs as number,
                ...(typeof raw.signedInAtMs === "number" ? { signedInAtMs: raw.signedInAtMs } : {}),
                ...(typeof raw.verifiedAtMs === "number" ? { verifiedAtMs: raw.verifiedAtMs } : {}),
                ...(typeof raw.epoch === "number" ? { epoch: raw.epoch } : {}),
                ...(typeof raw.endpoint === "string" ? { endpoint: raw.endpoint } : {}),
                ...(typeof raw.deviceServiceId === "string"
                  ? { deviceServiceId: raw.deviceServiceId }
                  : {}),
                ...(typeof raw.brokerCredential === "string"
                  ? { brokerCredential: raw.brokerCredential }
                  : {}),
              }),
            catch: (error) => mapSignInFailureResponse(error),
          }).pipe(
            Effect.map(({ environment }): CompanyBaseServiceResponse => ({
              status: 200,
              body: {
                ok: true,
                contract: COMPANY_BASE_MAC_CONTRACT,
                environment,
              },
            })),
            Effect.catch((failureResponse) => Effect.succeed(failureResponse)),
          );
        }),
      ),
    ),
    // Local revocation trigger (Desktop clear / sign-out).
    HttpRouter.add(
      "POST",
      `${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/:companyId/revoke`,
      withLoopbackLocalAuth(({ request }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          const companyId = decodeParam(params.companyId);
          if (!isValidCompanyBaseUuid(companyId)) {
            return { status: 400, body: { ok: false, error: "invalid" } };
          }
          const body = yield* readBoundedJsonBody(request);
          if (!body.ok) {
            return {
              status: COMPANY_BASE_MAC_REFUSAL_STATUS[body.code],
              body: { ok: false, error: body.code },
            };
          }
          if (
            !isPlainObject(body.value) ||
            !hasOnlyAllowedKeys(body.value, LOCAL_REVOKE_BODY_KEYS) ||
            typeof body.value.newEpoch !== "number" ||
            !Number.isSafeInteger(body.value.newEpoch) ||
            body.value.newEpoch < 1 ||
            (body.value.reason !== undefined && typeof body.value.reason !== "string")
          ) {
            return { status: 400, body: { ok: false, error: "invalid_request" } };
          }
          const newEpoch = body.value.newEpoch;
          const reason = body.value.reason;
          return yield* Effect.tryPromise({
            try: () =>
              service.revokeEpoch({
                companyId,
                newEpoch,
                ...(reason !== undefined ? { reason } : {}),
              }),
            catch: () => "unavailable" as const,
          }).pipe(
            Effect.map(({ receipt, clearedPins, environment }): CompanyBaseServiceResponse => ({
              status: 200,
              body: {
                ok: true,
                contract: COMPANY_BASE_MAC_CONTRACT,
                companyId: receipt.companyId,
                previousEpoch: receipt.previousEpoch,
                newEpoch: receipt.newEpoch,
                clearedPins,
                cancelledTurns: receipt.cancelledTurns,
                allAcknowledged: receipt.allAcknowledged,
                unresolvedCount: receipt.unresolvedCount,
                environment,
              },
            })),
            Effect.orElseSucceed((): CompanyBaseServiceResponse => ({
              status: 503,
              body: { ok: false, error: "unavailable" },
            })),
          );
        }),
      ),
    ),
  );
}

export interface CompanyBaseBrokerRoutesOptions {
  readonly service: CompanyBaseInferenceServiceShape;
  readonly brokerToken?: string | undefined;
}

/**
 * Authenticated broker endpoints (`/atum/company-base/v1/status/:companyId`, `/dispatch`, `/revoke`).
 * Accepts ONLY a company-scoped `cbm_*` credential bound to `(companyId, activeEpoch)` or an
 * explicit `brokerToken` — NEVER Personal Work session/OAuth/pairing tokens.
 */
export function makeCompanyBaseBrokerRoutesLayer(options: CompanyBaseBrokerRoutesOptions) {
  const { service, brokerToken } = options;

  const isAuthorizedForCompany = (companyId: string, bearer: string | null): boolean => {
    if (bearer === null) return false;
    if (
      brokerToken !== undefined &&
      brokerToken.length > 0 &&
      constantTimeEqual(bearer, brokerToken)
    ) {
      return true;
    }
    return service.verifyCompanyBrokerCredential(companyId, bearer);
  };

  const withContractAndHeaders = Effect.fn("baseInferenceHttp.withContractAndHeaders")(function* <
    R,
  >(
    optionsArg: { readonly dispatchPhase?: boolean },
    handler: (ctx: {
      readonly request: HttpServerRequest.HttpServerRequest;
      readonly bearer: string;
    }) => Effect.Effect<CompanyBaseServiceResponse, never, R>,
  ) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const preDispatchExtra = optionsArg.dispatchPhase ? { dispatched: false } : undefined;
    if (
      hasRefusedSmuggledHeader(
        request.headers as Readonly<Record<string, string | string[] | undefined>>,
      )
    ) {
      return refusalHttpResponse("capability_off", preDispatchExtra);
    }
    if (!hasValidContractHeader(request.headers[COMPANY_BASE_MAC_CONTRACT_HEADER])) {
      return refusalHttpResponse("contract_unsupported", preDispatchExtra);
    }
    const bearer = extractBearerToken(request.headers.authorization);
    if (bearer === null) {
      return refusalHttpResponse("credential_denied", preDispatchExtra);
    }
    const response = yield* handler({ request, bearer });
    return jsonResponse(response);
  });

  return Layer.mergeAll(
    // Metadata-only Company Base environment status probe (zero raw credentials).
    HttpRouter.add(
      "GET",
      `${COMPANY_BASE_MAC_ROUTE_PREFIX}/status/:companyId`,
      withContractAndHeaders({}, ({ bearer }) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          const companyId = decodeParam(params.companyId);
          if (!isValidCompanyBaseUuid(companyId)) {
            return { status: 400, body: { ok: false, error: "invalid" } };
          }
          if (!isAuthorizedForCompany(companyId, bearer)) {
            return { status: 401, body: { ok: false, error: "credential_denied" } };
          }
          return service.probeStatus(companyId);
        }),
      ),
    ),
    // Stateless `atum.company-base-mac/1` inference dispatch.
    HttpRouter.add(
      "POST",
      `${COMPANY_BASE_MAC_ROUTE_PREFIX}/dispatch`,
      withContractAndHeaders({ dispatchPhase: true }, ({ request, bearer }) =>
        Effect.gen(function* () {
          const body = yield* readBoundedJsonBody(request);
          if (!body.ok) {
            return {
              status: COMPANY_BASE_MAC_REFUSAL_STATUS[body.code],
              body: { ok: false, error: body.code, dispatched: false },
            };
          }
          const candidateCompanyId =
            isPlainObject(body.value) && typeof body.value.companyId === "string"
              ? body.value.companyId
              : null;
          if (candidateCompanyId === null || !isValidCompanyBaseUuid(candidateCompanyId)) {
            // Check broker token first so unauthenticated callers don't get schema validation oracle.
            const hasGlobalBroker =
              brokerToken !== undefined &&
              brokerToken.length > 0 &&
              constantTimeEqual(bearer, brokerToken);
            if (!hasGlobalBroker) {
              return {
                status: 401,
                body: { ok: false, error: "credential_denied", dispatched: false },
              };
            }
            return {
              status: 400,
              body: { ok: false, error: "invalid_request", dispatched: false },
            };
          }
          if (!isAuthorizedForCompany(candidateCompanyId, bearer)) {
            return {
              status: 401,
              body: { ok: false, error: "credential_denied", dispatched: false },
            };
          }
          return yield* Effect.tryPromise({
            try: () => service.dispatchInference(body.value),
            catch: () => "authority_unavailable" as const,
          }).pipe(
            Effect.orElseSucceed((): CompanyBaseServiceResponse => ({
              status: 503,
              body: { ok: false, error: "authority_unavailable", dispatched: true },
            })),
          );
        }),
      ),
    ),
    // Immediate Epoch Revocation & Process-Group Cancellation.
    HttpRouter.add(
      "POST",
      `${COMPANY_BASE_MAC_ROUTE_PREFIX}/revoke`,
      withContractAndHeaders({}, ({ request, bearer }) =>
        Effect.gen(function* () {
          const body = yield* readBoundedJsonBody(request);
          if (!body.ok) {
            return {
              status: COMPANY_BASE_MAC_REFUSAL_STATUS[body.code],
              body: { ok: false, error: body.code },
            };
          }
          if (
            !isPlainObject(body.value) ||
            !hasOnlyAllowedKeys(body.value, BROKER_REVOKE_BODY_KEYS) ||
            body.value.contract !== COMPANY_BASE_MAC_CONTRACT ||
            !isValidCompanyBaseUuid(body.value.companyId) ||
            typeof body.value.newEpoch !== "number" ||
            !Number.isSafeInteger(body.value.newEpoch) ||
            body.value.newEpoch < 1 ||
            (body.value.reason !== undefined && typeof body.value.reason !== "string")
          ) {
            const hasGlobalBroker =
              brokerToken !== undefined &&
              brokerToken.length > 0 &&
              constantTimeEqual(bearer, brokerToken);
            if (!hasGlobalBroker) {
              return { status: 401, body: { ok: false, error: "credential_denied" } };
            }
            return { status: 400, body: { ok: false, error: "invalid_request" } };
          }
          const companyId = body.value.companyId;
          if (!isAuthorizedForCompany(companyId, bearer)) {
            return { status: 401, body: { ok: false, error: "credential_denied" } };
          }
          const newEpoch = body.value.newEpoch;
          const reason = body.value.reason;
          return yield* Effect.tryPromise({
            try: () =>
              service.revokeEpoch({
                companyId,
                newEpoch,
                ...(reason !== undefined ? { reason } : {}),
              }),
            catch: () => "unavailable" as const,
          }).pipe(
            Effect.map(({ receipt, clearedPins, environment }): CompanyBaseServiceResponse => ({
              status: 200,
              body: {
                ok: true,
                contract: COMPANY_BASE_MAC_CONTRACT,
                companyId: receipt.companyId,
                previousEpoch: receipt.previousEpoch,
                newEpoch: receipt.newEpoch,
                clearedPins,
                cancelledTurns: receipt.cancelledTurns,
                allAcknowledged: receipt.allAcknowledged,
                unresolvedCount: receipt.unresolvedCount,
                environment,
              },
            })),
            Effect.orElseSucceed((): CompanyBaseServiceResponse => ({
              status: 503,
              body: { ok: false, error: "unavailable" },
            })),
          );
        }),
      ),
    ),
  );
}

/**
 * Production Company Base Mac HTTP layer (`atum.company-base-mac/1`).
 * Mounts ONLY when `ATUM_COMPANY_BASE_MAC_ENABLED` is enabled and `CompanyMode` (0646) is inactive.
 * Leaves Personal Work (0592) and Company Work (0646) untouched when disabled.
 */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const companyMode = yield* CompanyMode;
    const runtimeConfig = readCompanyBaseMacRuntimeConfig();
    if (companyMode.isCompanyMode || !runtimeConfig.enabled) {
      return Layer.empty;
    }

    const config = yield* ServerConfig.ServerConfig;
    const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
    const envIdRaw = String(yield* serverEnvironment.getEnvironmentId);
    const deviceServiceId =
      runtimeConfig.deviceServiceId && isValidCompanyBaseUuid(runtimeConfig.deviceServiceId)
        ? runtimeConfig.deviceServiceId
        : isValidCompanyBaseUuid(envIdRaw)
          ? envIdRaw
          : NodeCrypto.randomUUID();

    // Derive isolated state root strictly disjoint from Personal Work `baseDir`/`stateDir`.
    const baseStateRoot =
      runtimeConfig.stateDir && NodePath.isAbsolute(runtimeConfig.stateDir)
        ? runtimeConfig.stateDir
        : NodePath.join(NodePath.dirname(config.baseDir), ".atum-company-base");

    const service = makeCompanyBaseInferenceService({
      baseStateRoot,
      deviceServiceId,
      ...(runtimeConfig.endpoint ? { defaultEndpoint: runtimeConfig.endpoint } : {}),
      ...(runtimeConfig.allowedEndpointSuffixes
        ? { allowedEndpointSuffixes: runtimeConfig.allowedEndpointSuffixes }
        : {}),
      personalIdentity: {
        personalRoots: {
          personalWorkStateDir: config.baseDir,
          additionalForbiddenRoots: [config.stateDir],
        },
      },
    });

    return Layer.mergeAll(
      makeCompanyBaseLocalRoutesLayer({ service, localToken: runtimeConfig.localToken }),
      makeCompanyBaseBrokerRoutesLayer({ service, brokerToken: runtimeConfig.brokerToken }),
      Layer.succeed(CompanyBaseInferenceService, service),
    );
  }),
);
