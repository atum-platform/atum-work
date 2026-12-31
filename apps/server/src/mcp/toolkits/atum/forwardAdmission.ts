// oxlint-disable effecttsgo/global-fetch -- Direct loopback /native-consent fetch outside Effect HttpClient.
// oxlint-disable effecttsgo/global-date -- Local grant expiry checks and timeout accounting.
// oxlint-disable effecttsgo/node-builtin-import -- Private consent adapter state, never model arguments.
import { policyOwner, toolsEndpoint, token as connectorToken } from "./config.ts";
import { HttpServerResponse } from "effect/http";
import * as Schema from "effect/Schema";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";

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
/** How often a running scoped launch re-reads the signed pair for a withdrawal. */
export const WITHDRAWAL_RECHECK_MS: number = 2_000;
export const DESKTOP_CONNECTOR_UNRESPONSIVE_CODE = "desktop_connector_unresponsive" as const;

export const desktopConnectorUnresponsiveResponse = HttpServerResponse.jsonUnsafe(
  { error: DESKTOP_CONNECTOR_UNRESPONSIVE_CODE },
  {
    status: 503,
    headers: {
      "cache-control": "no-store",
      "x-atum-admission-error": DESKTOP_CONNECTOR_UNRESPONSIVE_CODE,
    },
  },
);

interface NativeConsentOptions {
  readonly endpoint: string;
  readonly token: string;
  readonly timeoutMs?: number;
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

// A caller-supplied endpoint must never receive the startup credential or replace a configured host.
function nativeConnector(options?: NativeConsentOptions): NativeConsentOptions | undefined {
  if (toolsEndpoint === undefined && connectorToken === undefined) return options;
  if (!toolsEndpoint || !connectorToken) throw new Error("Invalid private connector");
  return { endpoint: toolsEndpoint, token: connectorToken };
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

async function readNativeConsent({ endpoint, token, timeoutMs }: NativeConsentOptions) {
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
  const unavailable = (causeReason: string) =>
    new DesktopConnectorUnresponsiveError({
      code: DESKTOP_CONNECTOR_UNRESPONSIVE_CODE,
      causeReason,
      elapsedMs: Math.max(0, Date.now() - startedAt),
    });
  // A single deadline covers both headers and consumption of the response stream.
  const signal = AbortSignal.timeout(timeoutMs ?? NATIVE_CONSENT_TIMEOUT_MS);
  let response: Response;
  try {
    response = await globalThis.fetch(url, {
      redirect: "manual",
      headers: { authorization: `Bearer ${token}` },
      signal,
    });
  } catch (error) {
    throw unavailable(classifyFetchFailure(error));
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    if (response.status >= 500 && response.status < 600)
      throw unavailable(`http_${response.status}`);
    // Refuse all redirects without following Location or relying on fetch's error text.
    throw new Error("Consent unavailable");
  }
  try {
    return ((await response.json()) as { grants?: unknown } | null)?.grants;
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("Consent unavailable", { cause: error });
    throw unavailable(signal.aborted ? "timeout" : classifyFetchFailure(error));
  }
}

function includesClient(rows: unknown, clientId: string): boolean {
  if (
    !Array.isArray(rows) ||
    !rows.every((row) => typeof row?.clientId === "string" && row.clientId.length > 0)
  )
    throw new Error("Consent unavailable");
  return rows.some((row: ForwardGrant) => row.clientId === clientId);
}

function isTransientSnapshotError(error: unknown): boolean {
  return (
    (typeof error === "object" &&
      error !== null &&
      (error as NodeJS.ErrnoException).code === "ENOENT") ||
    (error instanceof Error && error.message === "Consent snapshot changed")
  );
}

/** A disabled client remains native. Only a successful lookup can establish non-membership. */
export async function lookupAtumClient(
  path: string,
  clientId: string,
  options?: NativeConsentOptions,
): Promise<boolean> {
  // Membership needs an authentic list, not live consent: with no grants (or after a revoke) an
  // ordinary client must still read as ordinary, exactly as the connector's empty list did.
  if (policyOwner !== undefined) return includesClient(await signedConsent(path, true), clientId);
  const connector = nativeConnector(options);
  try {
    if (includesClient(await privateJson(path), clientId)) return true;
  } catch (error) {
    // On cold bootstrap or atomic rotation, consult /native-consent rather than misclassifying
    // a transient missing/rotating local snapshot as permanent 403. Security/permission errors
    // (symlink, world-readable, malformed JSON) still fail closed immediately.
    if (connector === undefined || !isTransientSnapshotError(error)) throw error;
  }
  // Cold bootstrap may have associated the client since the last snapshot.
  return connector !== undefined && includesClient(await readNativeConsent(connector), clientId);
}

/** Best-effort probe only. Authorization uses the throwing lookup above. */
export async function isAtumClient(
  path: string,
  clientId: string,
  options?: NativeConsentOptions,
): Promise<boolean> {
  return lookupAtumClient(path, clientId, options).catch(() => false);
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
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK | (NodeFS.constants.O_NOFOLLOW ?? 0),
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

// One pinned connector, owner and home for the lifetime of this server. Check both files on
// every admission (including post-call); a cached grant must never mask revocation or key loss.
let latestSequence = 0;
const CONSENT_REQUIRED = "Owner consent required";
const SIGNED_CONSENT_REREAD_MS = [25, 50, 75] as const;
// Desktop replaces the array and then its signature with two durable renames. A request landing
// between them sees a torn pair: re-read briefly instead of answering a healthy Mac with 403.
// A verified revocation is final at once, and nothing is admitted without a full verification.
async function signedConsent(path: string, membership = false): Promise<unknown[]> {
  return rereadTornPair(() => readSignedConsent(path, membership));
}
async function rereadTornPair<A>(read: () => Promise<A>): Promise<A> {
  if (!policyOwner || !connectorToken || !localMacId)
    throw new Error("Missing private consent identity");
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await read();
    } catch (error) {
      const wait = SIGNED_CONSENT_REREAD_MS[attempt];
      if (wait === undefined || (error instanceof Error && error.message === CONSENT_REQUIRED))
        throw error;
      await NodeTimersPromises.setTimeout(wait);
    }
  }
}
async function readSignedConsent(path: string, membership: boolean): Promise<unknown[]> {
  const { body, rows } = await readSignedPair(path);
  if (
    !membership &&
    (body.revoked !== false || body.consentGranted !== true || body.expiresAt <= Date.now())
  )
    throw new Error(CONSENT_REQUIRED);
  return rows;
}
/** The authentic signed pair, whatever it grants. Callers decide what its contents permit. */
async function readSignedPair(path: string) {
  if (!policyOwner || !connectorToken || !localMacId)
    throw new Error("Missing private consent identity");
  const [directory, file, signature] = await Promise.all([
    NodeFSP.lstat(NodePath.dirname(path)),
    NodeFSP.lstat(path, { bigint: true }),
    NodeFSP.lstat(`${path}.policy`, { bigint: true }),
  ]);
  if (!directory.isDirectory() || file.nlink !== 1n || signature.nlink !== 1n)
    throw new Error("Invalid consent location");
  const stamp = snapshotStamp(file);
  const [rows, envelope] = await Promise.all([
    privateJson(path, stamp),
    privateJson(`${path}.policy`, snapshotStamp(signature)),
  ]);
  const { body, hmac } = envelope as {
    body: {
      version: number;
      accountId: string;
      hostId: string;
      generation: number;
      sequence: number;
      updatedAt: number;
      expiresAt: number;
      consentGranted: boolean;
      revoked: boolean;
      stamp: string;
    };
    hmac: string;
  };
  const expected = NodeCrypto.createHmac("sha256", connectorToken)
    .update("atum-forward-policy-v1\n")
    .update(JSON.stringify([body, rows]))
    .digest();
  if (
    typeof hmac !== "string" ||
    !/^[0-9a-f]{64}$/.test(hmac) ||
    !NodeCrypto.timingSafeEqual(expected, Buffer.from(hmac, "hex")) ||
    body.version !== 1 ||
    body.accountId !== policyOwner ||
    body.hostId !== localMacId ||
    body.stamp !== stamp ||
    !Number.isSafeInteger(body.generation) ||
    body.generation < 1 ||
    !Number.isSafeInteger(body.sequence) ||
    body.sequence < Math.max(1, latestSequence) ||
    !Number.isFinite(body.updatedAt) ||
    !Number.isFinite(body.expiresAt) ||
    !Array.isArray(rows) ||
    !rows.every(
      (row: ForwardGrant) =>
        row.binding.owner === policyOwner &&
        row.actor === policyOwner &&
        row.binding.mac === localMacId &&
        row.binding.consent_revision === body.generation,
    )
  )
    throw new Error("Invalid signed consent");
  latestSequence = body.sequence;
  return { body, rows: rows as unknown[] };
}

/** Native admission is negotiated signed-only, so a withdrawal can be read without the connector. */
export const signedPolicyConfigured = () => policyOwner !== undefined;

/**
 * Whether the owner has withdrawn exactly this grant. Only an authentic signed pair can say so:
 * a newer signed generation retires every older grant, and within the same generation only one
 * unambiguous disabled row for this exact grant does. Expiry, a missing or duplicated row, a
 * rotated client, a rollback, and an unreadable, torn or tampered pair all leave it unknown.
 */
export async function originalGrantWithdrawn(path: string, original: ForwardGrant) {
  if (!signedPolicyConfigured()) return false;
  let pair: Awaited<ReturnType<typeof readSignedPair>>;
  try {
    pair = await rereadTornPair(() => readSignedPair(path));
  } catch {
    return false;
  }
  const revision = original.binding.consent_revision;
  if (pair.body.generation !== revision) return pair.body.generation > revision;
  const rows = (pair.rows as ForwardGrant[]).filter((row) => row.clientId === original.clientId);
  const row = rows[0];
  return (
    rows.length === 1 &&
    row !== undefined &&
    row.enabled === false &&
    consentFingerprint(row) === consentFingerprint(original)
  );
}

export async function forwardGrant(
  path: string,
  clientId: string,
  now?: number,
  force = false,
  options?: NativeConsentOptions,
): Promise<ForwardGrant> {
  // The host can revoke consent without rewriting the local snapshot.
  // When the live Desktop /native-consent connector is configured, consult it directly without
  // pre-statting the local snapshot file (which is unused in remote mode and can transiently
  // ENOENT during cold boot or rotation, misclassifying healthy/503 states as permanent 403).
  const signed = policyOwner !== undefined;
  const remote = signed ? undefined : nativeConnector(options);
  let stamp = "";
  let saved: { until: number; stamp: string; rows: unknown } | undefined;
  let rows: unknown;
  if (signed) {
    rows = await signedConsent(path);
  } else if (remote) {
    try {
      rows = await readNativeConsent(remote);
    } catch (error) {
      cache.delete(path);
      throw error;
    }
  } else {
    stamp = await NodeFSP.lstat(path, { bigint: true })
      .then(snapshotStamp)
      .catch((error) => {
        cache.delete(path);
        throw error;
      });
    saved = cache.get(path);
    if (!force && saved && saved.stamp === stamp && saved.until > (now ?? Date.now())) {
      rows = saved.rows;
      // Refresh LRU position on hit.
      cache.delete(path);
      cache.set(path, saved);
    } else {
      try {
        rows = await privateJson(path, stamp);
      } catch (error) {
        cache.delete(path);
        throw error;
      }
    }
  }
  if (!Array.isArray(rows)) {
    cache.delete(path);
    throw new Error("Consent unavailable");
  }
  const matches = rows.filter((g: ForwardGrant) => g.clientId === clientId);
  const g = matches[0] as ForwardGrant | undefined;
  if (
    matches.length !== 1 ||
    !g ||
    g.enabled !== true ||
    !Number.isFinite(g.expiresAt) ||
    g.expiresAt <= (now ?? Date.now()) ||
    !g.binding ||
    !localMacId ||
    g.binding.mac !== localMacId ||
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
  if (!signed && !remote && rows !== saved?.rows) {
    setCachedGrantRows(path, {
      until: (now ?? Date.now()) + FORWARD_GRANT_CACHE_TTL_MS,
      stamp,
      rows,
    });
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
  const fresh = await forwardGrant(path, saved.clientId, undefined, force, options);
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

/** The grant a thread was created under. `scopedLaunch` is the request key of a scoped relay launch. */
export type NativeThreadBinding = ForwardGrant & { readonly scopedLaunch?: string };

export async function bindNativeThread(
  path: string,
  threadId: string,
  grant: ForwardGrant,
  learning = false,
  scopedLaunch?: string,
) {
  const directory = `${path}.threads`;
  await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
  const target = `${directory}/${digest(threadId)}.json`;
  const bytes = JSON.stringify(scopedLaunch === undefined ? grant : { ...grant, scopedLaunch });
  try {
    await NodeFSP.writeFile(target, bytes, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const existing = (await privateJson(target)) as NativeThreadBinding;
    if (learning && sameLearningOwner(existing, grant)) return;
    if (
      existing.clientId !== grant.clientId ||
      JSON.stringify(existing.binding) !== JSON.stringify(grant.binding) ||
      // A scoped launch never adopts a thread that another launch bound.
      (scopedLaunch !== undefined && existing.scopedLaunch !== scopedLaunch)
    )
      throw new ForwardAdmissionError({ message: "Native thread binding changed" });
  }
}
/** The binding as it was written, before any fresh grant replaces it. */
export async function savedThreadBinding(
  path: string,
  threadId: string,
): Promise<NativeThreadBinding | undefined> {
  try {
    return (await privateJson(`${path}.threads/${digest(threadId)}.json`)) as NativeThreadBinding;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
export async function nativeThreadGrant(
  path: string,
  threadId: string,
): Promise<ForwardGrant | undefined> {
  const saved = await savedThreadBinding(path, threadId);
  if (saved === undefined) return undefined;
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
