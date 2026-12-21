// @effect-diagnostics globalFetch:off
// @effect-diagnostics globalDate:off
// @effect-diagnostics nodeBuiltinImport:off -- Private consent adapter state, never model arguments.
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
export const forwardGrantsFile = process.env.ATUM_WORK_FORWARD_GRANTS_FILE;
delete process.env.ATUM_WORK_FORWARD_GRANTS_FILE;
export const localMacId = process.env.ATUM_WORK_MAC_ID;
delete process.env.ATUM_WORK_MAC_ID;
const cache = new Map<string, { until: number; stamp: string; rows: unknown }>();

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
export async function isAtumClient(path: string, clientId: string): Promise<boolean> {
  const rows = await privateJson(path).catch(() => []);
  if (Array.isArray(rows) && rows.some((g: ForwardGrant) => g.clientId === clientId)) return true;
  // Cold bootstrap has just associated the DCR client on S2. Ask the host once
  // during approval; ordinary client invocations never enter this path.
  if (!toolsEndpoint || !connectorToken) return false;
  const url = new URL(toolsEndpoint);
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
  try {
    const response = await globalThis.fetch(url, {
      redirect: "error",
      headers: { authorization: `Bearer ${connectorToken}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { grants?: ForwardGrant[] };
    return Array.isArray(body.grants) && body.grants.some((g) => g.clientId === clientId);
  } catch {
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
): Promise<ForwardGrant> {
  const stamp = await NodeFSP.lstat(path, { bigint: true })
    .then(snapshotStamp)
    .catch((error) => {
      cache.delete(path);
      throw error;
    });
  // The host can revoke consent without rewriting the local snapshot.
  const remote = Boolean(toolsEndpoint && connectorToken);
  const saved = cache.get(path);
  let rows: unknown;
  if (!remote && !force && saved && saved.stamp === stamp && saved.until > now) {
    rows = saved.rows;
    // Refresh LRU position on hit.
    cache.delete(path);
    cache.set(path, saved);
  } else {
    try {
      if (toolsEndpoint && connectorToken) {
        const url = new URL(toolsEndpoint);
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
        const response = await globalThis.fetch(url, {
          redirect: "error",
          headers: { authorization: `Bearer ${connectorToken}` },
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw new Error("Consent unavailable");
        rows = ((await response.json()) as { grants: unknown }).grants;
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
  if (
    matches.length !== 1 ||
    !g ||
    g.enabled !== true ||
    !Number.isFinite(g.expiresAt) ||
    g.expiresAt <= now ||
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
): Promise<ForwardGrant> {
  const saved = JSON.parse(metadata) as ForwardGrant;
  const fresh = await forwardGrant(path, saved.clientId, Date.now(), force);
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
