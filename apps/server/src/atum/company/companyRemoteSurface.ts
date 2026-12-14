/** Company-mode remote surface isolation: 404 non-company tunnel routes, no /mcp or phone door (§4.3). */
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Dedicated loopback tunnel ingress server in company mode.
import * as NodeHttp from "node:http";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { MCP_HTTP_PATH, WORK_AGENT_MCP_PATH } from "../../httpCors.ts";
import { requestUrl } from "../../requestUrl.ts";
import { CompanyMode, type CompanyModeActive } from "./companyMode.ts";

export const COMPANY_DOOR_PATH_PREFIX = "/atum/company/v1/";
export const COMPANY_LOOPBACK_IDENTITY_PATH = "/atum/company/v1/identity";
export const COMPANY_LOOPBACK_LOCAL_PREFIX = "/atum/company/v1/local/";
export const PHONE_DOOR_PATH_PREFIX = "/atum/phone/v1/";

const REMOTE_SESSION_SUBJECTS: ReadonlySet<string> = new Set(["one-time-token", "cloud-connect"]);

const REMOTE_SUBJECT_PREFIXES = ["mcp-approval:", "peer-link:"] as const;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "::1",
  "[::1]",
  "::ffff:127.0.0.1",
  "localhost",
]);

const TUNNEL_OR_FORWARDED_HEADERS = [
  "cf-ray",
  "cf-connecting-ip",
  "x-forwarded-host",
  "x-forwarded-for",
  "x-forwarded-proto",
  "forwarded",
] as const;

/** Whether `subject` belongs to a remote/paired client (never permitted in company mode). */
export function isCompanyDisallowedRemoteSubject(subject: string): boolean {
  if (REMOTE_SESSION_SUBJECTS.has(subject)) return true;
  return REMOTE_SUBJECT_PREFIXES.some((prefix) => subject.startsWith(prefix));
}

export function isLoopbackAddress(address: string | undefined): boolean {
  if (address === undefined) return false;
  const normalized = address.trim().toLowerCase();
  if (normalized.length === 0) return false;
  return LOOPBACK_HOSTS.has(normalized);
}

export function isCompanyDoorPath(pathname: string): boolean {
  return pathname.startsWith(COMPANY_DOOR_PATH_PREFIX);
}

export function isCompanyLoopbackOnlyPath(pathname: string): boolean {
  return (
    pathname === COMPANY_LOOPBACK_IDENTITY_PATH ||
    pathname === "/atum/company/v1/local" ||
    pathname.startsWith(COMPANY_LOOPBACK_LOCAL_PREFIX)
  );
}

export function isCompanyForbiddenLocalOrRemotePath(pathname: string): boolean {
  return (
    pathname === MCP_HTTP_PATH ||
    pathname.startsWith(`${MCP_HTTP_PATH}/`) ||
    pathname === WORK_AGENT_MCP_PATH ||
    pathname.startsWith(`${WORK_AGENT_MCP_PATH}/`) ||
    pathname.startsWith("/.well-known/oauth-protected-resource") ||
    pathname.startsWith("/.well-known/oauth-authorization-server") ||
    pathname === "/atum/phone/v1" ||
    pathname.startsWith(PHONE_DOOR_PATH_PREFIX)
  );
}

function hostHeaderHostname(rawHost: string | undefined): string | null {
  if (!rawHost) return null;
  const trimmed = rawHost.trim().toLowerCase();
  if (trimmed.length === 0) return null;
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end === -1 ? trimmed : trimmed.slice(0, end + 1);
  }
  const colonIndex = trimmed.indexOf(":");
  return colonIndex === -1 ? trimmed : trimmed.slice(0, colonIndex);
}

/**
 * Determine whether an HTTP request arrived over a tunnel / managed origin (or non-loopback host)
 * rather than direct local Desktop loopback.
 */
export function isRequestViaManagedOrRemoteOrigin(
  request: {
    readonly headers: Readonly<Record<string, string | string[] | undefined>>;
    readonly remoteAddress?: string | undefined;
  },
  managedOriginHostnames?: ReadonlySet<string>,
): boolean {
  for (const header of TUNNEL_OR_FORWARDED_HEADERS) {
    const raw = request.headers[header];
    if (typeof raw === "string" && raw.trim().length > 0) return true;
    if (Array.isArray(raw) && raw.some((v) => v.trim().length > 0)) return true;
  }
  if (request.remoteAddress !== undefined && !isLoopbackAddress(request.remoteAddress)) {
    return true;
  }
  const rawHost = request.headers["host"];
  const hostValue = Array.isArray(rawHost) ? rawHost[0] : rawHost;
  const hostname = hostHeaderHostname(hostValue);
  if (hostname !== null) {
    if (managedOriginHostnames?.has(hostname)) return true;
    if (!LOOPBACK_HOSTS.has(hostname)) return true;
  }
  return false;
}

/**
 * Strictly true only for direct local-loopback requests (Desktop Main or local Desktop renderer
 * with `t3code://` / loopback `Origin`), never tunneled, forwarded, or remote-origin requests.
 */
export function isCompanyLocalLoopbackHttpRequest(request: {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly remoteAddress?: Option.Option<string> | string | undefined;
  readonly source?: unknown;
}): boolean {
  const sourceSocket = (
    request.source as { readonly socket?: { readonly remoteAddress?: string } } | undefined
  )?.socket;
  const rawRemoteAddress =
    typeof request.remoteAddress === "string"
      ? request.remoteAddress
      : request.remoteAddress !== undefined && Option.isSome(request.remoteAddress)
        ? request.remoteAddress.value
        : sourceSocket?.remoteAddress;
  if (!isLoopbackAddress(rawRemoteAddress)) {
    return false;
  }
  if (
    isRequestViaManagedOrRemoteOrigin({
      headers: request.headers,
      remoteAddress: rawRemoteAddress,
    })
  ) {
    return false;
  }
  const rawOrigin = request.headers["origin"];
  const origin = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;
  if (origin !== undefined && origin.trim().length > 0) {
    const trimmed = origin.trim();
    if (trimmed !== "t3code://app" && trimmed !== "t3code-dev://app") {
      try {
        const parsed = new URL(trimmed);
        if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
          return false;
        }
      } catch {
        return false;
      }
    }
  }
  return true;
}

/**
 * Evaluate the company remote surface HTTP gate for a single request.
 * Returns `404` when blocked, or `null` when allowed to continue.
 */
export function evaluateCompanyHttpSurfaceGate(input: {
  readonly pathname: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly remoteAddress?: string | undefined;
  readonly managedOriginHostnames?: ReadonlySet<string>;
}):
  | { readonly blocked: true; readonly status: 404; readonly reason: string }
  | { readonly blocked: false } {
  // Never serve /mcp or phone door on any interface in company mode.
  if (isCompanyForbiddenLocalOrRemotePath(input.pathname)) {
    return {
      blocked: true,
      status: 404,
      reason: "path_forbidden_in_company_mode",
    };
  }
  // Loopback-only identity and host-control routes must never be reachable over the managed tunnel or forwarded headers.
  if (
    isCompanyLoopbackOnlyPath(input.pathname) &&
    isRequestViaManagedOrRemoteOrigin(input, input.managedOriginHostnames)
  ) {
    return {
      blocked: true,
      status: 404,
      reason: "identity_loopback_only",
    };
  }
  // Any request arriving via the managed tunnel / remote origin may ONLY reach /atum/company/v1/*.
  if (
    isRequestViaManagedOrRemoteOrigin(input, input.managedOriginHostnames) &&
    !isCompanyDoorPath(input.pathname)
  ) {
    return {
      blocked: true,
      status: 404,
      reason: "managed_origin_non_company_path",
    };
  }
  return { blocked: false };
}

/**
 * Global HTTP router middleware applied ONLY when `CompanyMode` is active.
 * Absent company mode, passes requests through untouched.
 */
export const layerCompanyRemoteSurfaceMiddleware = HttpRouter.middleware(
  (httpEffect) =>
    Effect.flatMap(Effect.serviceOption(CompanyMode), (companyMode) => {
      if (Option.isNone(companyMode) || !companyMode.value.isCompanyMode) {
        return httpEffect;
      }
      return Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
        const url = requestUrl(request);
        const pathname = Option.isSome(url)
          ? url.value.pathname
          : (request.url.split("?", 1)[0] ?? "/");
        const sourceSocket = (
          request.source as { readonly socket?: { readonly remoteAddress?: string } } | undefined
        )?.socket;
        const remoteAddress =
          Option.getOrUndefined(request.remoteAddress) ?? sourceSocket?.remoteAddress;
        const verdict = evaluateCompanyHttpSurfaceGate({
          pathname,
          headers: request.headers as Readonly<Record<string, string | string[] | undefined>>,
          remoteAddress,
        });
        if (verdict.blocked) {
          return Effect.succeed(
            HttpServerResponse.text("Not Found", {
              status: 404,
              headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
            }),
          );
        }
        return httpEffect;
      });
    }),
  { global: true },
);

/**
 * Loopback-only company identity route reporting `profileDigest` (§4.3).
 * Mounted only when company mode is active; returns 404 outside company mode or over tunnel/forwarded headers.
 */
export const layerCompanyLoopbackIdentityRoute = HttpRouter.add(
  "GET",
  COMPANY_LOOPBACK_IDENTITY_PATH,
  Effect.gen(function* () {
    const companyMode = yield* Effect.serviceOption(CompanyMode);
    if (
      Option.isNone(companyMode) ||
      !companyMode.value.isCompanyMode ||
      companyMode.value.active === null
    ) {
      return HttpServerResponse.text("Not Found", { status: 404 });
    }
    const request = yield* HttpServerRequest.HttpServerRequest;
    const sourceSocket = (
      request.source as { readonly socket?: { readonly remoteAddress?: string } } | undefined
    )?.socket;
    const remoteAddress =
      Option.getOrUndefined(request.remoteAddress) ?? sourceSocket?.remoteAddress;
    if (
      isRequestViaManagedOrRemoteOrigin({
        headers: request.headers as Readonly<Record<string, string | string[] | undefined>>,
        remoteAddress,
      })
    ) {
      return HttpServerResponse.text("Not Found", { status: 404 });
    }
    const serverEnv = yield* ServerEnvironment.ServerEnvironment;
    const environmentId = yield* serverEnv.getEnvironmentId;
    const active: CompanyModeActive = companyMode.value.active;
    return HttpServerResponse.jsonUnsafe(
      {
        environmentId,
        companyId: active.companyId,
        designation: active.designation,
        homeId: active.homeId,
        boundProjectId: active.boundProjectId,
        profileDigest: active.profileDigest,
      },
      {
        status: 200,
        headers: {
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      },
    );
  }),
);

export type CompanyDoorRawHandler = (
  req: NodeHttp.IncomingMessage,
  res: NodeHttp.ServerResponse,
  pathname: string,
) => void | Promise<void>;

export interface CompanyDoorTunnelHandlerRegistryShape {
  readonly getHandler: () => CompanyDoorRawHandler | null;
  readonly setHandler: (handler: CompanyDoorRawHandler | null) => void;
}

export class CompanyDoorTunnelHandlerRegistry extends Context.Service<
  CompanyDoorTunnelHandlerRegistry,
  CompanyDoorTunnelHandlerRegistryShape
>()("t3/atum/company/companyRemoteSurface/CompanyDoorTunnelHandlerRegistry") {}

export const layerCompanyDoorTunnelHandlerRegistry: Layer.Layer<CompanyDoorTunnelHandlerRegistry> =
  Layer.sync(CompanyDoorTunnelHandlerRegistry, () => {
    let handler: CompanyDoorRawHandler | null = null;
    return CompanyDoorTunnelHandlerRegistry.of({
      getHandler: () => handler,
      setHandler: (next) => {
        handler = next;
      },
    });
  });

export interface CompanyManagedTunnelIngressShape {
  /** Loopback origin passed to `cloudLink` as the managed tunnel's ingress target in company mode. */
  readonly origin: string;
  /** Register or replace the `/atum/company/v1/*` door handler (used by W1b and tests). */
  readonly setDoorHandler: (handler: CompanyDoorRawHandler | null) => void;
}

export class CompanyTunnelIngressError extends Schema.TaggedError<CompanyTunnelIngressError>()(
  "CompanyTunnelIngressError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Company tunnel ingress failed: ${this.reason}`;
  }
}

export class CompanyManagedTunnelIngress extends Context.Service<
  CompanyManagedTunnelIngress,
  CompanyManagedTunnelIngressShape
>()("t3/atum/company/companyRemoteSurface/CompanyManagedTunnelIngress") {}

/** Start loopback HTTP ingress for the managed tunnel; answers 404 outside `/atum/company/v1/*` (§4.3). */
export const startCompanyManagedTunnelIngress = (options?: {
  readonly doorHandler?: CompanyDoorRawHandler | null;
  readonly getDoorHandler?: () => CompanyDoorRawHandler | null;
}) =>
  Effect.acquireRelease(
    Effect.callback<
      {
        readonly server: NodeHttp.Server;
        readonly origin: string;
        readonly setDoorHandler: (handler: CompanyDoorRawHandler | null) => void;
      },
      CompanyTunnelIngressError
    >((resume) => {
      let currentHandler: CompanyDoorRawHandler | null = options?.doorHandler ?? null;
      const server = NodeHttp.createServer((req, res) => {
        const rawUrl = req.url ?? "/";
        const pathname = rawUrl.split("?", 1)[0] ?? "/";
        res.setHeader("cache-control", "no-store");
        res.setHeader("x-content-type-options", "nosniff");
        // Strictly allow ONLY `/atum/company/v1/*` (excluding loopback-only `/identity` and `/local/*`).
        if (!isCompanyDoorPath(pathname) || isCompanyLoopbackOnlyPath(pathname)) {
          res.statusCode = 404;
          res.setHeader("content-type", "text/plain; charset=utf-8");
          res.end("Not Found");
          return;
        }
        const activeHandler = currentHandler ?? options?.getDoorHandler?.() ?? null;
        if (activeHandler === null) {
          res.statusCode = 404;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: "company_door_not_mounted" }));
          return;
        }
        Promise.resolve(activeHandler(req, res, pathname)).catch(() => {
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ error: "internal_error" }));
          } else {
            res.end();
          }
        });
      });
      server.once("error", (cause) => {
        resume(
          Effect.fail(
            new CompanyTunnelIngressError({
              reason: "failed to listen on loopback ingress port",
              cause,
            }),
          ),
        );
      });
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr === null || typeof addr === "string") {
          server.close();
          resume(
            Effect.fail(
              new CompanyTunnelIngressError({
                reason: "bound to unexpected non-TCP address",
              }),
            ),
          );
          return;
        }
        resume(
          Effect.succeed({
            server,
            origin: `http://127.0.0.1:${addr.port}`,
            setDoorHandler: (handler: CompanyDoorRawHandler | null) => {
              currentHandler = handler;
            },
          }),
        );
      });
    }),
    ({ server }) =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  ).pipe(
    Effect.map(({ origin, setDoorHandler }) =>
      CompanyManagedTunnelIngress.of({ origin, setDoorHandler }),
    ),
  );

export const layerCompanyManagedTunnelIngress: Layer.Layer<
  CompanyManagedTunnelIngress,
  CompanyTunnelIngressError
> = Layer.effect(CompanyManagedTunnelIngress, startCompanyManagedTunnelIngress());
