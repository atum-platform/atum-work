/**
 * CompanyMode - REQ-SPACE-WORK-SPLIT-01 Phase 2 Wave W1a company-mode startup state and context.
 *
 * Absent `ATUM_COMPANY_MODE` (Personal Work default), `CompanyMode` resolves to inactive (`active: null`)
 * with zero behavioral change. When company mode IS requested, every required field is validated
 * fail-closed before the server binds or serves requests.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Canonical path resolution and SHA-256 profile digest.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Fail-closed startup validation reads explicit profile path when provided.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Non-blocking async canonical path resolution for request handlers.
import * as NodeFSP from "node:fs/promises";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Canonical workspace root containment.
import * as NodePath from "node:path";

import {
  type CompanyWorkBinding,
  type ManagedPolicyDocument,
  ProjectId,
  SERVER_EXIT_CODE_MANAGED_POLICY,
} from "@t3tools/contracts";
import { canonicalizeJsonValue } from "@t3tools/shared/canonicalDigest";
import {
  COMPANY_MANAGED_DRIVER_KIND,
  COMPANY_MANAGED_INSTANCE_ID,
  isForbiddenCompanyInheritedEnvKey,
  type CompanyAcpTrustedLaunchSpec,
} from "@t3tools/provider-acp/server/adapter";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";

export const COMPANY_MODE_ENV_KEYS = {
  enabled: "ATUM_COMPANY_MODE",
  companyId: "ATUM_COMPANY_ID",
  designationId: "ATUM_COMPANY_DESIGNATION_ID",
  designationEpoch: "ATUM_COMPANY_DESIGNATION_EPOCH",
  homeId: "ATUM_COMPANY_HOME_ID",
  workProjectId: "ATUM_COMPANY_WORK_PROJECT_ID",
  workspaceRoot: "ATUM_COMPANY_WORKSPACE_ROOT",
  profileJson: "ATUM_COMPANY_PROFILE_JSON",
  profilePath: "ATUM_COMPANY_PROFILE_PATH",
  expectedProfileDigest: "ATUM_COMPANY_PROFILE_DIGEST",
  launchCommandPath: "ATUM_COMPANY_LAUNCH_COMMAND_PATH",
  launchCommandArgsJson: "ATUM_COMPANY_LAUNCH_COMMAND_ARGS_JSON",
  launchEnvJson: "ATUM_COMPANY_LAUNCH_ENV_JSON",
  mountDoor: "ATUM_COMPANY_WORK_DOOR",
  mountDoorAlias: "ATUM_COMPANY_MOUNT_DOOR",
  connectorUrl: "ATUM_COMPANY_CONNECTOR_URL",
  connectorToken: "ATUM_COMPANY_CONNECTOR_TOKEN",
} as const;

export class CompanyModeStartupError extends Schema.TaggedError<CompanyModeStartupError>()(
  "CompanyModeStartupError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override readonly [Runtime.errorExitCode] = SERVER_EXIT_CODE_MANAGED_POLICY;

  override get message(): string {
    return `Company mode startup refused: ${this.reason}`;
  }
}

export interface CompanyModeStartInput {
  readonly companyId: string;
  readonly designationId: string;
  readonly designationEpoch: number;
  readonly homeId: string;
  readonly workProjectId?: ProjectId | undefined;
  readonly workspaceRoot: string;
  readonly profileJson?: string | undefined;
  readonly profilePath?: string | undefined;
  readonly expectedProfileDigest?: string | undefined;
  readonly launchCommandPath: string;
  readonly launchCommandArgs: ReadonlyArray<string>;
  readonly launchEnvironment: Readonly<Record<string, string>>;
  readonly mountDoor?: boolean | undefined;
  readonly connectorUrl?: string | undefined;
  readonly connectorToken?: string | undefined;
}

export interface CompanyModeActive {
  readonly companyId: string;
  readonly designation: {
    readonly id: string;
    readonly epoch: number;
  };
  readonly homeId: string;
  readonly binding: CompanyWorkBinding;
  readonly boundProjectId: ProjectId | null;
  readonly workspaceRoot: string;
  /** Precomputed canonical (symlink-resolved) `workspaceRoot` cached once at startup. */
  readonly canonicalWorkspaceRoot?: string | undefined;
  readonly trustedLaunch: CompanyAcpTrustedLaunchSpec;
  readonly profileDigest: string;
  readonly effectivePolicyDocument: ManagedPolicyDocument;
  /** Whether the external `/atum/company/v1/*` Company Door is mounted (false during unmounted pre-designation verification). */
  readonly mountDoor?: boolean | undefined;
  readonly connectorUrl: string | undefined;
  readonly connectorToken: string | undefined;
}

export interface CompanyModeShape {
  readonly isCompanyMode: boolean;
  readonly active: CompanyModeActive | null;
}

export class CompanyMode extends Context.Service<CompanyMode, CompanyModeShape>()(
  "t3/atum/company/companyMode",
) {}

export const INACTIVE_COMPANY_MODE: CompanyModeShape = CompanyMode.of({
  isCompanyMode: false,
  active: null,
});

export const layerInactive: Layer.Layer<CompanyMode> = Layer.succeed(
  CompanyMode,
  INACTIVE_COMPANY_MODE,
);

export const layerActive = (active: CompanyModeActive): Layer.Layer<CompanyMode> =>
  Layer.succeed(
    CompanyMode,
    CompanyMode.of({
      isCompanyMode: true,
      active,
    }),
  );

export function isCompanyModeRequestedEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const raw = env[COMPANY_MODE_ENV_KEYS.enabled]?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

export function isCompanyDoorMountRequestedEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const raw = (env[COMPANY_MODE_ENV_KEYS.mountDoor] ?? env[COMPANY_MODE_ENV_KEYS.mountDoorAlias])
    ?.trim()
    .toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

export function isCompanyDoorMounted(active: CompanyModeActive | null | undefined): boolean {
  return active?.mountDoor === true;
}

function requireNonEmptyString(
  value: string | undefined,
  label: string,
): Effect.Effect<string, CompanyModeStartupError> {
  const trimmed = value?.trim();
  if (!trimmed) {
    return Effect.fail(new CompanyModeStartupError({ reason: `missing required ${label}` }));
  }
  return Effect.succeed(trimmed);
}

function parseNonNegativeSafeInt(
  raw: string | undefined,
  label: string,
): Effect.Effect<number, CompanyModeStartupError> {
  if (raw === undefined || raw.trim().length === 0) {
    return Effect.fail(new CompanyModeStartupError({ reason: `missing required ${label}` }));
  }
  if (!/^\d+$/u.test(raw.trim())) {
    return Effect.fail(
      new CompanyModeStartupError({ reason: `invalid ${label}: expected non-negative integer` }),
    );
  }
  const parsed = Number(raw.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return Effect.fail(
      new CompanyModeStartupError({ reason: `invalid ${label}: out of safe integer range` }),
    );
  }
  return Effect.succeed(parsed);
}

function parseLaunchArgsJson(
  raw: string | undefined,
): Effect.Effect<ReadonlyArray<string>, CompanyModeStartupError> {
  if (raw === undefined || raw.trim().length === 0) {
    return Effect.fail(
      new CompanyModeStartupError({
        reason: `missing required ${COMPANY_MODE_ENV_KEYS.launchCommandArgsJson}`,
      }),
    );
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
      return Effect.fail(
        new CompanyModeStartupError({
          reason: `${COMPANY_MODE_ENV_KEYS.launchCommandArgsJson} must be a JSON string array`,
        }),
      );
    }
    return Effect.succeed(parsed);
  } catch (cause) {
    return Effect.fail(
      new CompanyModeStartupError({
        reason: `${COMPANY_MODE_ENV_KEYS.launchCommandArgsJson} is not valid JSON`,
        cause,
      }),
    );
  }
}

function parseLaunchEnvJson(
  raw: string | undefined,
): Effect.Effect<Readonly<Record<string, string>>, CompanyModeStartupError> {
  if (raw === undefined || raw.trim().length === 0) {
    return Effect.fail(
      new CompanyModeStartupError({
        reason: `missing required ${COMPANY_MODE_ENV_KEYS.launchEnvJson}`,
      }),
    );
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return Effect.fail(
        new CompanyModeStartupError({
          reason: `${COMPANY_MODE_ENV_KEYS.launchEnvJson} must be a JSON string map`,
        }),
      );
    }
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== "string") {
        return Effect.fail(
          new CompanyModeStartupError({
            reason: `${COMPANY_MODE_ENV_KEYS.launchEnvJson}["${key}"] must be a string`,
          }),
        );
      }
      if (isForbiddenCompanyInheritedEnvKey(key)) {
        return Effect.fail(
          new CompanyModeStartupError({
            reason: `company launch environment must not include forbidden variable "${key}"`,
          }),
        );
      }
      result[key] = value;
    }
    return Effect.succeed(result);
  } catch (cause) {
    return Effect.fail(
      new CompanyModeStartupError({
        reason: `${COMPANY_MODE_ENV_KEYS.launchEnvJson} is not valid JSON`,
        cause,
      }),
    );
  }
}

const CANONICAL_PATH_CACHE_MAX = 256;
const CANONICAL_PATH_CACHE_TTL_MS = 2_000;

interface CanonicalPathCacheEntry {
  readonly real: string;
  readonly expiresAt: number;
  readonly dev: number;
  readonly ino: number;
  readonly parentDev: number | null;
  readonly parentIno: number | null;
}

const canonicalPathCache = new Map<string, CanonicalPathCacheEntry>();
let canonicalPathNow: () => number = () => Date.now();

export function clearCompanyPathCacheForTests(): void {
  canonicalPathCache.clear();
  canonicalPathNow = () => Date.now();
}

export function setCompanyPathClockForTests(clock: () => number): void {
  canonicalPathNow = clock;
}

function readCachedCanonicalPathSync(cursor: string): string | undefined {
  const entry = canonicalPathCache.get(cursor);
  if (entry === undefined) return undefined;
  const now = canonicalPathNow();
  if (now >= entry.expiresAt) {
    canonicalPathCache.delete(cursor);
    return undefined;
  }
  const stat = NodeFS.lstatSync(cursor, { throwIfNoEntry: false });
  if (stat === undefined || stat.isSymbolicLink() || stat.dev !== entry.dev || stat.ino !== entry.ino) {
    canonicalPathCache.delete(cursor);
    return undefined;
  }
  const parent = NodePath.dirname(cursor);
  if (parent !== cursor) {
    const parentStat = NodeFS.lstatSync(parent, { throwIfNoEntry: false });
    const grandparent = NodePath.dirname(parent);
    if (
      parentStat === undefined ||
      parentStat.isSymbolicLink() ||
      parentStat.dev !== entry.parentDev ||
      parentStat.ino !== entry.parentIno ||
      // A moved subtree can preserve both inodes behind a newly inserted ancestor symlink.
      NodeFS.realpathSync.native(grandparent) !== grandparent
    ) {
      canonicalPathCache.delete(cursor);
      return undefined;
    }
  }
  // Refresh LRU order on hit.
  canonicalPathCache.delete(cursor);
  canonicalPathCache.set(cursor, entry);
  return entry.real;
}

function storeCachedCanonicalPath(
  cursor: string,
  real: string,
  stat: NodeFS.Stats | undefined,
  parentStat: NodeFS.Stats | undefined,
): void {
  // A resolved alias can be retargeted above the checked parent while preserving both
  // leaf inodes. Only cache paths whose lexical and physical locations already agree.
  if (cursor !== real || stat === undefined || stat.isSymbolicLink()) return;
  if (parentStat !== undefined && parentStat.isSymbolicLink()) return;
  canonicalPathCache.delete(cursor);
  canonicalPathCache.set(cursor, {
    real,
    expiresAt: canonicalPathNow() + CANONICAL_PATH_CACHE_TTL_MS,
    dev: stat.dev,
    ino: stat.ino,
    parentDev: parentStat?.dev ?? null,
    parentIno: parentStat?.ino ?? null,
  });
  while (canonicalPathCache.size > CANONICAL_PATH_CACHE_MAX) {
    const oldest = canonicalPathCache.keys().next().value;
    if (oldest === undefined) break;
    canonicalPathCache.delete(oldest);
  }
}

/**
 * Canonicalizes a filesystem path resolving symlinks on the deepest existing ancestor so
 * company-root containment checks cannot be bypassed via symlinks or `..` segments.
 * Uses a bounded inode-validated TTL cache to avoid repeated full realpath walks on hot paths.
 */
export function canonicalizeCompanyPath(candidatePath: string): string {
  const resolved = NodePath.resolve(candidatePath);
  const trailingSegments: Array<string> = [];
  let cursor = resolved;
  while (true) {
    const cached = readCachedCanonicalPathSync(cursor);
    if (cached !== undefined) {
      return trailingSegments.length === 0
        ? cached
        : NodePath.join(cached, ...trailingSegments.reverse());
    }
    try {
      const real = NodeFS.realpathSync(cursor);
      const stat = NodeFS.lstatSync(cursor, { throwIfNoEntry: false });
      const parent = NodePath.dirname(cursor);
      const parentStat =
        parent !== cursor ? NodeFS.lstatSync(parent, { throwIfNoEntry: false }) : undefined;
      storeCachedCanonicalPath(cursor, real, stat, parentStat);
      return trailingSegments.length === 0
        ? real
        : NodePath.join(real, ...trailingSegments.reverse());
    } catch (error) {
      // Only genuinely absent components may be appended to the nearest real ancestor.
      if (
        (error as NodeJS.ErrnoException).code !== "ENOENT" ||
        NodeFS.lstatSync(cursor, { throwIfNoEntry: false }) !== undefined
      )
        throw error;
      const parent = NodePath.dirname(cursor);
      if (parent === cursor) throw error;
      trailingSegments.push(NodePath.basename(cursor));
      cursor = parent;
    }
  }
}

async function readCachedCanonicalPathAsync(cursor: string): Promise<string | undefined> {
  const entry = canonicalPathCache.get(cursor);
  if (entry === undefined) return undefined;
  const now = canonicalPathNow();
  if (now >= entry.expiresAt) {
    canonicalPathCache.delete(cursor);
    return undefined;
  }
  const stat = await NodeFSP.lstat(cursor).catch(() => undefined);
  if (stat === undefined || stat.isSymbolicLink() || stat.dev !== entry.dev || stat.ino !== entry.ino) {
    canonicalPathCache.delete(cursor);
    return undefined;
  }
  const parent = NodePath.dirname(cursor);
  if (parent !== cursor) {
    const parentStat = await NodeFSP.lstat(parent).catch(() => undefined);
    const grandparent = NodePath.dirname(parent);
    if (
      parentStat === undefined ||
      parentStat.isSymbolicLink() ||
      parentStat.dev !== entry.parentDev ||
      parentStat.ino !== entry.parentIno ||
      // A moved subtree can preserve both inodes behind a newly inserted ancestor symlink.
      (await NodeFSP.realpath(grandparent).catch(() => undefined)) !== grandparent
    ) {
      canonicalPathCache.delete(cursor);
      return undefined;
    }
  }
  canonicalPathCache.delete(cursor);
  canonicalPathCache.set(cursor, entry);
  return entry.real;
}

/**
 * Non-blocking async variant of `canonicalizeCompanyPath` sharing the same bounded inode-validated
 * TTL cache so request handlers do not stall the Node event loop.
 */
export async function canonicalizeCompanyPathAsync(candidatePath: string): Promise<string> {
  const resolved = NodePath.resolve(candidatePath);
  const trailingSegments: Array<string> = [];
  let cursor = resolved;
  while (true) {
    const cached = await readCachedCanonicalPathAsync(cursor);
    if (cached !== undefined) {
      return trailingSegments.length === 0
        ? cached
        : NodePath.join(cached, ...trailingSegments.reverse());
    }
    try {
      const real = await NodeFSP.realpath(cursor);
      const stat = await NodeFSP.lstat(cursor).catch(() => undefined);
      const parent = NodePath.dirname(cursor);
      const parentStat =
        parent !== cursor ? await NodeFSP.lstat(parent).catch(() => undefined) : undefined;
      storeCachedCanonicalPath(cursor, real, stat, parentStat);
      return trailingSegments.length === 0
        ? real
        : NodePath.join(real, ...trailingSegments.reverse());
    } catch (error) {
      const existingStat = await NodeFSP.lstat(cursor).catch(() => undefined);
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || existingStat !== undefined) {
        throw error;
      }
      const parent = NodePath.dirname(cursor);
      if (parent === cursor) throw error;
      trailingSegments.push(NodePath.basename(cursor));
      cursor = parent;
    }
  }
}

export function validateCompanyTrustedLaunchSpec(input: {
  readonly launchCommandPath: string;
  readonly launchCommandArgs: ReadonlyArray<string>;
  readonly launchEnvironment: Readonly<Record<string, string>>;
}): Effect.Effect<CompanyAcpTrustedLaunchSpec, CompanyModeStartupError> {
  const commandPath = input.launchCommandPath.trim();
  if (commandPath.length === 0 || !NodePath.isAbsolute(commandPath)) {
    return Effect.fail(
      new CompanyModeStartupError({
        reason: "company launch commandPath must be a non-empty absolute path",
      }),
    );
  }
  const cleanEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.launchEnvironment)) {
    if (isForbiddenCompanyInheritedEnvKey(key)) {
      return Effect.fail(
        new CompanyModeStartupError({
          reason: `company launch environment must not include forbidden variable "${key}"`,
        }),
      );
    }
    cleanEnv[key] = value;
  }
  return Effect.succeed({
    instanceId: COMPANY_MANAGED_INSTANCE_ID,
    driver: COMPANY_MANAGED_DRIVER_KIND,
    commandPath,
    commandArgs: [...input.launchCommandArgs],
    environment: cleanEnv,
  });
}

/** Parse company-mode start input from process environment; returns `null` when company mode is absent. */
export const parseCompanyModeStartInputFromEnv = Effect.fn("CompanyMode.parseStartInputFromEnv")(
  function* (env: Readonly<Record<string, string | undefined>> = process.env) {
    if (!isCompanyModeRequestedEnv(env)) {
      return null;
    }
    const companyId = yield* requireNonEmptyString(
      env[COMPANY_MODE_ENV_KEYS.companyId],
      COMPANY_MODE_ENV_KEYS.companyId,
    );
    const designationId = yield* requireNonEmptyString(
      env[COMPANY_MODE_ENV_KEYS.designationId],
      COMPANY_MODE_ENV_KEYS.designationId,
    );
    const designationEpoch = yield* parseNonNegativeSafeInt(
      env[COMPANY_MODE_ENV_KEYS.designationEpoch],
      COMPANY_MODE_ENV_KEYS.designationEpoch,
    );
    const homeId = yield* requireNonEmptyString(
      env[COMPANY_MODE_ENV_KEYS.homeId],
      COMPANY_MODE_ENV_KEYS.homeId,
    );
    const workspaceRoot = yield* requireNonEmptyString(
      env[COMPANY_MODE_ENV_KEYS.workspaceRoot],
      COMPANY_MODE_ENV_KEYS.workspaceRoot,
    );
    if (!NodePath.isAbsolute(workspaceRoot)) {
      return yield* new CompanyModeStartupError({
        reason: `${COMPANY_MODE_ENV_KEYS.workspaceRoot} must be an absolute path`,
      });
    }
    const launchCommandPath = yield* requireNonEmptyString(
      env[COMPANY_MODE_ENV_KEYS.launchCommandPath],
      COMPANY_MODE_ENV_KEYS.launchCommandPath,
    );
    const launchCommandArgs = yield* parseLaunchArgsJson(
      env[COMPANY_MODE_ENV_KEYS.launchCommandArgsJson],
    );
    const launchEnvironment = yield* parseLaunchEnvJson(env[COMPANY_MODE_ENV_KEYS.launchEnvJson]);
    const rawWorkProjectId = env[COMPANY_MODE_ENV_KEYS.workProjectId]?.trim();
    const rawProfileJson = env[COMPANY_MODE_ENV_KEYS.profileJson];
    const rawProfilePath = env[COMPANY_MODE_ENV_KEYS.profilePath]?.trim();
    const rawExpectedDigest = env[COMPANY_MODE_ENV_KEYS.expectedProfileDigest]?.trim();
    const mountDoor = isCompanyDoorMountRequestedEnv(env);
    const connectorUrl = env[COMPANY_MODE_ENV_KEYS.connectorUrl]?.trim() || undefined;
    const connectorToken = env[COMPANY_MODE_ENV_KEYS.connectorToken]?.trim() || undefined;
    const canonicalWorkspaceRoot = yield* Effect.try({
      try: () => canonicalizeCompanyPath(workspaceRoot),
      catch: () => new CompanyModeStartupError({ reason: "Cannot resolve company workspace root" }),
    });
    return {
      companyId,
      designationId,
      designationEpoch,
      homeId,
      ...(rawWorkProjectId ? { workProjectId: ProjectId.make(rawWorkProjectId) } : {}),
      workspaceRoot: canonicalWorkspaceRoot,
      ...(rawProfileJson !== undefined ? { profileJson: rawProfileJson } : {}),
      ...(rawProfilePath ? { profilePath: rawProfilePath } : {}),
      ...(rawExpectedDigest ? { expectedProfileDigest: rawExpectedDigest.toLowerCase() } : {}),
      launchCommandPath,
      launchCommandArgs,
      launchEnvironment,
      mountDoor,
      connectorUrl,
      connectorToken,
    } satisfies CompanyModeStartInput;
  },
);

/** Deterministic SHA-256 hex digest of a canonicalized effective `ManagedPolicyDocument`. */
export function computeCompanyProfileDigest(document: ManagedPolicyDocument): string {
  const canonicalJson = JSON.stringify(canonicalizeJsonValue(document));
  return NodeCrypto.createHash("sha256").update(canonicalJson, "utf8").digest("hex");
}

/** Helper to read the optional active company mode without requiring the service in non-company tests. */
export const getActiveCompanyMode: Effect.Effect<CompanyModeActive | null> = Effect.serviceOption(
  CompanyMode,
).pipe(
  Effect.map(
    Option.match({
      onNone: () => null,
      onSome: (service) => service.active,
    }),
  ),
);
