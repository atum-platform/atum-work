/**
 * CompanyMode - REQ-SPACE-WORK-SPLIT-01 Phase 2 Wave W1a company-mode startup state and context.
 *
 * Absent `ATUM_COMPANY_MODE` (Personal Work default), `CompanyMode` resolves to inactive (`active: null`)
 * with zero behavioral change. When company mode IS requested, every required field is validated
 * fail-closed before the server binds or serves requests.
 */
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Canonical path resolution and SHA-256 profile digest.
import * as NodeCrypto from "node:crypto";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Fail-closed startup validation reads explicit profile path when provided.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Canonical workspace root containment.
import * as NodePath from "node:path";

import {
  type CompanyWorkBinding,
  type ManagedPolicyDocument,
  ProjectId,
  SERVER_EXIT_CODE_MANAGED_POLICY,
} from "@t3tools/contracts";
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

/**
 * Canonicalizes a filesystem path resolving symlinks on the deepest existing ancestor so
 * company-root containment checks cannot be bypassed via symlinks or `..` segments.
 */
export function canonicalizeCompanyPath(candidatePath: string): string {
  const resolved = NodePath.resolve(candidatePath);
  const trailingSegments: Array<string> = [];
  let cursor = resolved;
  while (true) {
    try {
      const real = NodeFS.realpathSync(cursor);
      return trailingSegments.length === 0
        ? real
        : NodePath.join(real, ...trailingSegments.reverse());
    } catch {
      const parent = NodePath.dirname(cursor);
      if (parent === cursor) {
        return resolved;
      }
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
    const connectorUrl =
      env[COMPANY_MODE_ENV_KEYS.connectorUrl]?.trim() ||
      env["ATUM_CONNECTOR_URL"]?.trim() ||
      undefined;
    const connectorToken =
      env[COMPANY_MODE_ENV_KEYS.connectorToken]?.trim() ||
      env["ATUM_CONNECTOR_TOKEN"]?.trim() ||
      undefined;
    return {
      companyId,
      designationId,
      designationEpoch,
      homeId,
      ...(rawWorkProjectId ? { workProjectId: ProjectId.make(rawWorkProjectId) } : {}),
      workspaceRoot: canonicalizeCompanyPath(workspaceRoot),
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

function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJsonValue);
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    const ordered: Record<string, unknown> = {};
    for (const [key, entryValue] of entries) {
      ordered[key] = canonicalizeJsonValue(entryValue);
    }
    return ordered;
  }
  return value;
}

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
