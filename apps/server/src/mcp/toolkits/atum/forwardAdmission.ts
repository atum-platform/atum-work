// oxlint-disable effecttsgo/global-fetch -- Direct loopback /native-consent fetch outside Effect HttpClient.
// oxlint-disable effecttsgo/global-date -- Local grant expiry checks and timeout accounting.
// oxlint-disable effecttsgo/node-builtin-import -- Private consent adapter state, never model arguments.
import { toolsEndpoint, token as connectorToken } from "./config.ts";
import * as Schema from "effect/Schema";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeCrypto from "node:crypto";

export interface ForwardGrant {
  clientId: string;
  binding: {
    owner: string;
    agent: string;
    generation: string;
    mac: string;
    consent_revision: number;
  };
  actor: string;
  audience: "owner_dm" | "owner_schedule";
  expiresAt: number;
  enabled: boolean;
  allowedAgents?: readonly string[];
}

const CANONICAL_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_ALLOWED_AGENTS = 256;
export const FORWARD_GRANT_CACHE_TTL_MS = 20_000;
export const FORWARD_GRANT_CACHE_MAX_ENTRIES = 64;
export const NATIVE_CONSENT_TIMEOUT_MS = 2_500;
export const DESKTOP_CONNECTOR_UNRESPONSIVE_CODE = "desktop_connector_unresponsive" as const;

export interface NativeConsentOptions {
  readonly timeoutMs?: number;
  readonly endpoint?: string;
  readonly token?: string;
}

export interface ForwardAdmissionTestOverride {
  readonly forwardGrantsFile?: string | undefined;
  readonly localMacId?: string | undefined;
  readonly toolsEndpoint?: string | undefined;
  readonly connectorToken?: string | undefined;
  readonly timeoutMs?: number | undefined;
}

export class DesktopConnectorUnresponsiveError extends Schema.TaggedError<DesktopConnectorUnresponsiveError>()(
  "DesktopConnectorUnresponsiveError",
  {
    code: Schema.Literal(DESKTOP_CONNECTOR_UNRESPONSIVE_CODE),
    causeReason: Schema.String,
    elapsedMs: Schema.Number,
  },
) {
  override get message(): string {
    return `Desktop connector unresponsive (${this.causeReason}) after ${this.elapsedMs}ms`;
  }
}

const isDesktopConnectorUnresponsiveSchema = Schema.is(DesktopConnectorUnresponsiveError);

export function isDesktopConnectorUnresponsiveError(
  error: unknown,
): error is DesktopConnectorUnresponsiveError {
  return (
    isDesktopConnectorUnresponsiveSchema(error) ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === DESKTOP_CONNECTOR_UNRESPONSIVE_CODE &&
      typeof (error as { causeReason?: unknown }).causeReason === "string" &&
      typeof (error as { elapsedMs?: unknown }).elapsedMs === "number")
  );
}

export const forwardGrantsFile = process.env.ATUM_WORK_FORWARD_GRANTS_FILE;
delete process.env.ATUM_WORK_FORWARD_GRANTS_FILE;
export const localMacId = process.env.ATUM_WORK_MAC_ID;
delete process.env.ATUM_WORK_MAC_ID;
const cache = new Map<string, { until: number; stamp: string; rows: unknown }>();
let testOverride: ForwardAdmissionTestOverride | undefined;

export function setForwardAdmissionTestOverride(
  override: ForwardAdmissionTestOverride | undefined,
): void {
  testOverride = override;
  cache.clear();
}

export function activeForwardGrantsFile(): string | undefined {
  return testOverride && "forwardGrantsFile" in testOverride
    ? testOverride.forwardGrantsFile
    : forwardGrantsFile;
}

function activeLocalMacId(): string | undefined {
  return testOverride && "localMacId" in testOverride ? testOverride.localMacId : localMacId;
}

function resolveNativeConsentConfig(options?: NativeConsentOptions): {
  readonly endpoint: string | undefined;
  readonly token: string | undefined;
  readonly timeoutMs: number;
} {
  const endpoint =
    options?.endpoint ??
    (testOverride && "toolsEndpoint" in testOverride ? testOverride.toolsEndpoint : toolsEndpoint);
  const token =
    options?.token ??
    (testOverride && "connectorToken" in testOverride
      ? testOverride.connectorToken
      : connectorToken);
  const timeoutMs = options?.timeoutMs ?? testOverride?.timeoutMs ?? NATIVE_CONSENT_TIMEOUT_MS;
  return { endpoint, token, timeoutMs };
}

function isTimeoutOrAbortError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === "TimeoutError" || name === "AbortError";
}

function isRedirectFetchError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const cause = (error as { cause?: unknown }).cause;
  return (
    typeof cause === "object" &&
    cause !== null &&
    (cause as { message?: unknown }).message === "unexpected redirect"
  );
}

function classifyFetchFailure(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const err = error as {
      name?: unknown;
      code?: unknown;
      cause?: { name?: unknown; code?: unknown };
    };
    if (err.name === "TimeoutError" || err.cause?.name === "TimeoutError") return "timeout";
    if (err.name === "AbortError" || err.cause?.name === "AbortError") return "abort";
    if (typeof err.cause?.code === "string" && err.cause.code.length > 0) {
      return `network_${err.cause.code.toLowerCase()}`;
    }
    if (typeof err.code === "string" && err.code.length > 0) {
      return `network_${err.code.toLowerCase()}`;
    }
    if (error instanceof TypeError) return "network_error";
    if (typeof err.name === "string" && err.name.length > 0) return err.name.toLowerCase();
  }
  return "fetch_error";
}

export function invalidateForwardGrantCache(path?: string): void {
  if (path === undefined) cache.clear();
  else cache.delete(path);
}

export function forwardGrantCacheSize(): number {
  return cache.size;
}

function setCachedGrantRows(
  path: string,
  entry: { until: number; stamp: string; rows: unknown },
): void {
  cache.delete(path);
  cache.set(path, entry);
  while (cache.size > FORWARD_GRANT_CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

/** Membership comes from the host snapshot, including disabled clients. Never probe S2 for unrelated clients. */
export async function isAtumClient(
  path: string,
  clientId: string,
  options?: NativeConsentOptions,
): Promise<boolean> {
  const rows = await privateJson(path).catch(() => []);
  if (Array.isArray(rows) && rows.some((g: ForwardGrant) => g.clientId === clientId)) return true;
  // Cold bootstrap has just associated the DCR client on S2. Ask the host once
  // during approval; ordinary client invocations never enter this path.
  const { endpoint, token, timeoutMs } = resolveNativeConsentConfig(options);
  if (!endpoint || !token) return false;
  const url = new URL(endpoint);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    url.pathname !== "/ask" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return false;
  url.pathname = "/native-consent";
  const startedAt = Date.now();
  try {
    const response = await globalThis.fetch(url, {
      redirect: "error",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { grants?: ForwardGrant[] };
    return Array.isArray(body.grants) && body.grants.some((g) => g.clientId === clientId);
  } catch (error) {
    if (isTimeoutOrAbortError(error)) {
      process.stderr.write(
        `[atum] desktop_connector_unresponsive during isAtumClient (${classifyFetchFailure(error)}, ${Math.max(0, Date.now() - startedAt)}ms)\n`,
      );
    }
    return false;
  }
}

function snapshotStamp(stat: NodeFS.BigIntStats): string {
  if (!stat.isFile() || (stat.mode & 0o077n) !== 0n || stat.size > 1048576n)
    throw new Error("Invalid consent snapshot");
  return `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}:${stat.mode}`;
}

async function privateJson(path: string, expectedStamp?: string): Promise<unknown> {
  const stamp = expectedStamp ?? snapshotStamp(await NodeFSP.lstat(path, { bigint: true }));
  const handle = await NodeFSP.open(
    path,
    NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NOFOLLOW ?? 0),
  );
  try {
    if (snapshotStamp(await handle.stat({ bigint: true })) !== stamp)
      throw new Error("Consent snapshot changed");
    const bytes = await handle.readFile("utf8");
    if (snapshotStamp(await NodeFSP.lstat(path, { bigint: true })) !== stamp)
      throw new Error("Consent snapshot changed");
    return JSON.parse(bytes);
  } finally {
    await handle.close();
  }
}

export async function forwardGrant(
  path: string,
  clientId: string,
  now = Date.now(),
  force = false,
  options?: NativeConsentOptions,
): Promise<ForwardGrant> {
  const stamp = await NodeFSP.lstat(path, { bigint: true })
    .then(snapshotStamp)
    .catch((error) => {
      cache.delete(path);
      throw error;
    });
  // The host can revoke consent without rewriting the local snapshot.
  const { endpoint, token, timeoutMs } = resolveNativeConsentConfig(options);
  const remote = Boolean(endpoint && token);
  const saved = cache.get(path);
  let rows: unknown;
  if (!remote && !force && saved && saved.stamp === stamp && saved.until > now) {
    rows = saved.rows;
    // Refresh LRU position on hit.
    cache.delete(path);
    cache.set(path, saved);
  } else {
    try {
      if (endpoint && token) {
        const url = new URL(endpoint);
        if (
          url.protocol !== "http:" ||
          url.hostname !== "127.0.0.1" ||
          url.pathname !== "/ask" ||
          url.username ||
          url.password ||
          url.search ||
          url.hash
        )
          throw new Error("Invalid private connector");
        url.pathname = "/native-consent";
        const startedAt = Date.now();
        let response: Response;
        try {
          response = await globalThis.fetch(url, {
            redirect: "error",
            headers: { authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (error) {
          if (isRedirectFetchError(error)) {
            throw new Error("Consent unavailable", { cause: error });
          }
          throw new DesktopConnectorUnresponsiveError({
            code: DESKTOP_CONNECTOR_UNRESPONSIVE_CODE,
            causeReason: classifyFetchFailure(error),
            elapsedMs: Math.max(0, Date.now() - startedAt),
          });
        }
        if (response.status >= 500) {
          throw new DesktopConnectorUnresponsiveError({
            code: DESKTOP_CONNECTOR_UNRESPONSIVE_CODE,
            causeReason: `http_${response.status}`,
            elapsedMs: Math.max(0, Date.now() - startedAt),
          });
        }
        if (!response.ok) throw new Error("Consent unavailable");
        let parsed: { grants?: unknown };
        try {
          parsed = (await response.json()) as { grants?: unknown };
        } catch (error) {
          if (error instanceof SyntaxError) {
            throw new Error("Consent unavailable", { cause: error });
          }
          throw new DesktopConnectorUnresponsiveError({
            code: DESKTOP_CONNECTOR_UNRESPONSIVE_CODE,
            causeReason: classifyFetchFailure(error),
            elapsedMs: Math.max(0, Date.now() - startedAt),
          });
        }
        rows = parsed?.grants;
      } else rows = await privateJson(path, stamp);
    } catch (error) {
      cache.delete(path);
      throw error;
    }
  }
  if (!Array.isArray(rows)) {
    cache.delete(path);
    throw new Error("Consent unavailable");
  }
  const matches = rows.filter((g: ForwardGrant) => g.clientId === clientId);
  const g = matches[0] as ForwardGrant | undefined;
  const macId = activeLocalMacId();
  if (
    matches.length !== 1 ||
    !g ||
    g.enabled !== true ||
    !Number.isFinite(g.expiresAt) ||
    g.expiresAt <= now ||
    !g.binding ||
    !macId ||
    g.binding.mac !== macId ||
    ![g.binding.owner, g.binding.agent, g.binding.generation, g.binding.mac].every(
      (v) => typeof v === "string" && v.length > 0,
    ) ||
    g.actor !== g.binding.owner ||
    !["owner_dm", "owner_schedule"].includes(g.audience) ||
    !Number.isSafeInteger(g.binding.consent_revision) ||
    g.binding.consent_revision < 1 ||
    (g.allowedAgents !== undefined &&
      (!Array.isArray(g.allowedAgents) ||
        g.allowedAgents.length > MAX_ALLOWED_AGENTS ||
        !g.allowedAgents.every((v) => typeof v === "string" && CANONICAL_UUID_PATTERN.test(v))))
  ) {
    cache.delete(path);
    throw new Error("Owner consent required");
  }
  if (!remote && rows !== saved?.rows) {
    setCachedGrantRows(path, { until: now + FORWARD_GRANT_CACHE_TTL_MS, stamp, rows });
  }
  return g;
}
const digest = (token: string) => NodeCrypto.createHash("sha256").update(token).digest("hex");
/** Consent lives in EnvironmentAuth client metadata, whose expiry/revocation is native. */
export async function admitForwardSession(
  path: string,
  metadata: string,
  force = false,
  options?: NativeConsentOptions,
): Promise<ForwardGrant> {
  const saved = JSON.parse(metadata) as ForwardGrant;
  const fresh = await forwardGrant(path, saved.clientId, Date.now(), force, options);
  if (consentFingerprint(saved) !== consentFingerprint(fresh)) {
    cache.delete(path);
    throw new Error("Consent changed; reapprove");
  }
  return fresh;
}

export class ForwardAdmissionError extends Schema.TaggedError<ForwardAdmissionError>()(
  "ForwardAdmissionError",
  { message: Schema.String },
) {}

export const consentFingerprint = (grant: ForwardGrant) =>
  JSON.stringify({
    clientId: grant.clientId,
    binding: grant.binding,
    actor: grant.actor,
    audience: grant.audience,
    hermesSessionId: (grant as ForwardGrant & { hermesSessionId?: string }).hermesSessionId,
  });

export const serializeForwardGrant = (grant: ForwardGrant) => JSON.stringify(grant);

export function learningOwnerKey(grant: ForwardGrant) {
  const { owner, agent, mac } = grant.binding;
  return JSON.stringify([owner, agent, mac]);
}

export function sameLearningOwner(a: ForwardGrant, b: ForwardGrant) {
  return (
    a.audience === "owner_dm" &&
    b.audience === "owner_dm" &&
    learningOwnerKey(a) === learningOwnerKey(b)
  );
}

export async function bindNativeThread(
  path: string,
  threadId: string,
  grant: ForwardGrant,
  learning = false,
) {
  const directory = `${path}.threads`;
  await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
  const target = `${directory}/${digest(threadId)}.json`;
  const bytes = JSON.stringify(grant);
  try {
    await NodeFSP.writeFile(target, bytes, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const existing = (await privateJson(target)) as ForwardGrant;
    if (learning && sameLearningOwner(existing, grant)) return;
    if (
      existing.clientId !== grant.clientId ||
      JSON.stringify(existing.binding) !== JSON.stringify(grant.binding)
    )
      throw new ForwardAdmissionError({ message: "Native thread binding changed" });
  }
}
export async function nativeThreadGrant(
  path: string,
  threadId: string,
): Promise<ForwardGrant | undefined> {
  let saved: ForwardGrant;
  try {
    saved = (await privateJson(`${path}.threads/${digest(threadId)}.json`)) as ForwardGrant;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const fresh = await forwardGrant(path, saved.clientId);
  if (
    !["owner", "agent", "generation", "mac"].every(
      (k) =>
        saved.binding[k as keyof typeof saved.binding] ===
        fresh.binding[k as keyof typeof fresh.binding],
    ) ||
    fresh.binding.consent_revision < saved.binding.consent_revision
  )
    throw new ForwardAdmissionError({ message: "Native thread identity changed" });
  return fresh;
}
