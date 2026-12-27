/** Company profile loader beside ManagedPolicy; active only in company mode (§4.3). */
import * as NodeModule from "node:module";

import {
  isRuntimeModeAbove,
  ManagedPolicyDocument,
  type ManagedPolicyClient,
  type ManagedPolicyLimits,
  type ManagedPolicySetting,
  type ManagedProviderInstance,
  type ManagedProviderLimits,
  type ManagedUpdatesPolicy,
  type ProviderDriverKind,
  type RuntimeMode,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  layerWindowsRegistry,
  ManagedPolicyFileError,
  readManagedPolicy,
} from "@t3tools/shared/managedPolicyFile";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";

import * as ManagedLimits from "../../policy/managedLimits.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ManagedProviders from "../../policy/managedProviders.ts";
import {
  canonicalizeCompanyPath,
  CompanyMode,
  type CompanyModeActive,
  type CompanyModeStartInput,
  CompanyModeStartupError,
  computeCompanyProfileDigest,
  INACTIVE_COMPANY_MODE,
  parseCompanyModeStartInputFromEnv,
  validateCompanyTrustedLaunchSpec,
} from "./companyMode.ts";

const COMPANY_PROFILE_SOURCE = "company-profile";

const decodeCompanyProfileJsonExit = Schema.decodeUnknownExit(
  Schema.fromJsonString(ManagedPolicyDocument),
  { onExcessProperty: "error" },
);

const decodeCompanyProfileObjectExit = Schema.decodeUnknownExit(ManagedPolicyDocument, {
  onExcessProperty: "error",
});

/** Decode raw company profile JSON or object using the native `ManagedPolicyDocument` decoder. */
export function decodeCompanyProfileDocument(
  raw: unknown,
  source: string = COMPANY_PROFILE_SOURCE,
): Effect.Effect<ManagedPolicyDocument, ManagedPolicyFileError> {
  const decoded =
    typeof raw === "string"
      ? decodeCompanyProfileJsonExit(raw)
      : decodeCompanyProfileObjectExit(raw);
  if (Exit.isSuccess(decoded)) {
    return Effect.succeed(decoded.value);
  }
  const error = Cause.squash(decoded.cause);
  const detail = Schema.isSchemaError(error) ? ` (${error.message.replace(/\s*\n\s*/g, " ")})` : "";
  return Effect.fail(
    new ManagedPolicyFileError({
      path: source,
      reason: `company profile is not valid JSON or does not match ManagedPolicyDocument${detail}`,
      cause: decoded.cause,
    }),
  );
}

/** Validate mandatory company-profile invariants from §4.3. */
export function assertCompanyProfileBaseline(
  document: ManagedPolicyDocument,
  source: string = COMPANY_PROFILE_SOURCE,
): Effect.Effect<void, ManagedPolicyFileError> {
  const limits = document.limits;
  if (limits?.maxRuntimeMode !== "approval-required") {
    return Effect.fail(
      new ManagedPolicyFileError({
        path: source,
        reason: 'company profile must set limits.maxRuntimeMode to "approval-required"',
      }),
    );
  }
  if (limits.webhookTasks !== false) {
    return Effect.fail(
      new ManagedPolicyFileError({
        path: source,
        reason: "company profile must set limits.webhookTasks to false",
      }),
    );
  }
  if (limits.browserCookieImport !== false) {
    return Effect.fail(
      new ManagedPolicyFileError({
        path: source,
        reason: "company profile must set limits.browserCookieImport to false",
      }),
    );
  }
  if (limits.previewTunnel !== false) {
    return Effect.fail(
      new ManagedPolicyFileError({
        path: source,
        reason: "company profile must set limits.previewTunnel to false",
      }),
    );
  }
  const allowedDrivers = limits.providers?.allowedDrivers;
  if (
    allowedDrivers === undefined ||
    allowedDrivers.length === 0 ||
    !allowedDrivers.every((driver) => driver === "acpRegistry")
  ) {
    return Effect.fail(
      new ManagedPolicyFileError({
        path: source,
        reason: 'company profile must restrict limits.providers.allowedDrivers to ["acpRegistry"]',
      }),
    );
  }
  return Effect.void;
}

function stricterRuntimeMode(
  company: RuntimeMode | undefined,
  system: RuntimeMode | undefined,
): RuntimeMode | undefined {
  if (company === undefined) return system;
  if (system === undefined) return company;
  return isRuntimeModeAbove(company, system) ? system : company;
}

function stricterBooleanFlag(
  company: boolean | undefined,
  system: boolean | undefined,
): boolean | undefined {
  if (company === false || system === false) return false;
  if (company === true || system === true) return true;
  return undefined;
}

function intersectNonEmpty<T>(
  left: readonly [T, ...Array<T>] | undefined,
  right: readonly [T, ...Array<T>] | undefined,
):
  | { readonly _tag: "Unbounded" }
  | { readonly _tag: "Empty" }
  | { readonly _tag: "Some"; readonly values: [T, ...Array<T>] } {
  if (left === undefined && right === undefined) return { _tag: "Unbounded" };
  if (left === undefined) return { _tag: "Some", values: [...right!] as [T, ...Array<T>] };
  if (right === undefined) return { _tag: "Some", values: [...left] as [T, ...Array<T>] };
  const rightSet = new Set<T>(right);
  const intersection = left.filter((item) => rightSet.has(item));
  if (intersection.length === 0) return { _tag: "Empty" };
  return { _tag: "Some", values: intersection as [T, ...Array<T>] };
}

function mergeProviderInstancePins(
  company: Readonly<Record<string, ManagedProviderInstance>> | undefined,
  system: Readonly<Record<string, ManagedProviderInstance>> | undefined,
): Record<ProviderDriverKind, ManagedProviderInstance> | undefined {
  if (company === undefined && system === undefined) return undefined;
  const merged: Record<string, ManagedProviderInstance> = {};
  const keys = new Set([...Object.keys(company ?? {}), ...Object.keys(system ?? {})]);
  for (const driver of keys) {
    const c = company?.[driver];
    const s = system?.[driver];
    if (c === undefined && s !== undefined) {
      merged[driver] = s;
      continue;
    }
    if (s === undefined && c !== undefined) {
      merged[driver] = c;
      continue;
    }
    if (c !== undefined && s !== undefined) {
      const envMap = new Map<string, { readonly name: string; readonly value: string }>();
      for (const entry of c.environment ?? []) {
        envMap.set(entry.name, entry);
      }
      for (const entry of s.environment ?? []) {
        envMap.set(entry.name, entry);
      }
      const environment = [...envMap.values()];
      const binaryPath = s.binaryPath ?? c.binaryPath;
      const launchArgs = s.launchArgs ?? c.launchArgs;
      merged[driver] = {
        locked: c.locked || s.locked,
        ...(environment.length > 0 ? { environment } : {}),
        ...(binaryPath !== undefined ? { binaryPath } : {}),
        ...(launchArgs !== undefined ? { launchArgs } : {}),
      };
    }
  }
  return Object.keys(merged).length > 0
    ? (merged as Record<ProviderDriverKind, ManagedProviderInstance>)
    : undefined;
}

function combineUpdatesPolicy(
  company: ManagedUpdatesPolicy | undefined,
  system: ManagedUpdatesPolicy | undefined,
): ManagedUpdatesPolicy | undefined {
  if (company === undefined) return system;
  if (system === undefined) return company;
  const mode = company.mode === "off" || system.mode === "off" ? "off" : "auto";
  const allowNightly = stricterBooleanFlag(company.allowNightly, system.allowNightly);
  const feedUrl = system.feedUrl ?? company.feedUrl;
  return {
    mode,
    ...(feedUrl !== undefined ? { feedUrl } : {}),
    ...(allowNightly !== undefined ? { allowNightly } : {}),
  };
}

function combineSettings(
  company: Readonly<Record<string, ManagedPolicySetting>> | undefined,
  system: Readonly<Record<string, ManagedPolicySetting>> | undefined,
): Record<string, ManagedPolicySetting> | undefined {
  if (company === undefined && system === undefined) return undefined;
  const merged: Record<string, ManagedPolicySetting> = { ...company };
  for (const [key, systemSetting] of Object.entries(system ?? {})) {
    const companySetting = merged[key];
    if (companySetting === undefined) {
      merged[key] = systemSetting;
    } else if (systemSetting.locked) {
      // System administrator lock takes precedence over unlocked company default, and stays locked.
      merged[key] = systemSetting;
    } else if (companySetting.locked) {
      // Keep the stricter company lock.
      merged[key] = companySetting;
    } else {
      merged[key] = systemSetting;
    }
  }
  return merged;
}

/** Combine a company profile with an optional system policy by taking the stricter limit (§4.3). */
export const combineCompanyAndSystemPolicy = Effect.fn(
  "CompanyProfile.combineCompanyAndSystemPolicy",
)(function* (
  companyDocument: ManagedPolicyDocument,
  systemDocument: ManagedPolicyDocument | undefined,
  source: string = COMPANY_PROFILE_SOURCE,
) {
  yield* assertCompanyProfileBaseline(companyDocument, source);

  const cLimits = companyDocument.limits;
  const sLimits = systemDocument?.limits;

  const clients = intersectNonEmpty<ManagedPolicyClient>(cLimits?.clients, sLimits?.clients);
  if (clients._tag === "Empty") {
    return yield* new ManagedPolicyFileError({
      path: source,
      reason: "combining company profile and system policy leaves no allowed client types",
    });
  }

  const drivers = intersectNonEmpty<ProviderDriverKind>(
    cLimits?.providers?.allowedDrivers,
    sLimits?.providers?.allowedDrivers,
  );
  if (drivers._tag === "Empty") {
    return yield* new ManagedPolicyFileError({
      path: source,
      reason: "combining company profile and system policy leaves no allowed provider drivers",
    });
  }

  const maxRuntimeMode = stricterRuntimeMode(cLimits?.maxRuntimeMode, sLimits?.maxRuntimeMode);
  const connect = stricterBooleanFlag(cLimits?.connect, sLimits?.connect);
  const webhookTasks = stricterBooleanFlag(cLimits?.webhookTasks, sLimits?.webhookTasks);
  const telemetry = stricterBooleanFlag(cLimits?.telemetry, sLimits?.telemetry);
  const browserCookieImport = stricterBooleanFlag(
    cLimits?.browserCookieImport,
    sLimits?.browserCookieImport,
  );
  const previewTunnel = stricterBooleanFlag(cLimits?.previewTunnel, sLimits?.previewTunnel);
  const worktreeLayoutCommands = stricterBooleanFlag(
    cLimits?.worktreeLayoutCommands,
    sLimits?.worktreeLayoutCommands,
  );
  const mergedInstances = mergeProviderInstancePins(
    cLimits?.providers?.instances,
    sLimits?.providers?.instances,
  );
  const providers: ManagedProviderLimits | undefined =
    drivers._tag === "Some" || mergedInstances !== undefined
      ? {
          ...(drivers._tag === "Some" ? { allowedDrivers: drivers.values } : {}),
          ...(mergedInstances !== undefined ? { instances: mergedInstances } : {}),
        }
      : undefined;
  const updates = combineUpdatesPolicy(cLimits?.updates, sLimits?.updates);

  const combinedLimits: ManagedPolicyLimits = {
    ...(maxRuntimeMode !== undefined ? { maxRuntimeMode } : {}),
    ...(clients._tag === "Some" ? { clients: clients.values } : {}),
    ...(connect !== undefined ? { connect } : {}),
    ...(webhookTasks !== undefined ? { webhookTasks } : {}),
    ...(telemetry !== undefined ? { telemetry } : {}),
    ...(browserCookieImport !== undefined ? { browserCookieImport } : {}),
    ...(previewTunnel !== undefined ? { previewTunnel } : {}),
    ...(worktreeLayoutCommands !== undefined ? { worktreeLayoutCommands } : {}),
    ...(providers !== undefined ? { providers } : {}),
    ...(updates !== undefined ? { updates } : {}),
  };

  const settings = combineSettings(companyDocument.settings, systemDocument?.settings);
  const supportUrl = systemDocument?.supportUrl ?? companyDocument.supportUrl;
  const combined: ManagedPolicyDocument = {
    schemaVersion: 1,
    organization: companyDocument.organization,
    ...(supportUrl !== undefined ? { supportUrl } : {}),
    ...(settings !== undefined ? { settings } : {}),
    limits: combinedLimits,
  };

  // §4.3: The managed link is the company door's transport; a policy forbidding Connect refuses setup.
  if (!ManagedLimits.allowsConnect({ document: combined })) {
    return yield* new ManagedPolicyFileError({
      path: source,
      reason:
        "system or company policy forbids T3 Connect, which is required for the company host transport",
    });
  }

  return combined;
});

export interface LoadedCompanyRuntime {
  readonly policy: ManagedPolicy.ManagedPolicy["Service"];
  readonly active: CompanyModeActive;
}

const readCompanyProfileRaw = Effect.fn("companyProfile.readRaw")(function* (
  input: Pick<CompanyModeStartInput, "profileJson" | "profilePath">,
) {
  if (input.profileJson !== undefined) {
    if (input.profileJson.trim().length === 0) {
      return yield* new ManagedPolicyFileError({
        path: COMPANY_PROFILE_SOURCE,
        reason: "company profile JSON is empty",
      });
    }
    return { source: COMPANY_PROFILE_SOURCE, raw: input.profileJson };
  }
  if (input.profilePath !== undefined && input.profilePath.trim().length > 0) {
    const fs = yield* FileSystem.FileSystem;
    const path = input.profilePath.trim();
    const exists = yield* fs.exists(path).pipe(
      Effect.mapError(
        (cause) =>
          new ManagedPolicyFileError({
            path,
            reason: "company profile file cannot be checked",
            cause,
          }),
      ),
    );
    if (!exists) {
      return yield* new ManagedPolicyFileError({
        path,
        reason: "company profile file is missing",
      });
    }
    const raw = yield* fs.readFileString(path).pipe(
      Effect.mapError(
        (cause) =>
          new ManagedPolicyFileError({
            path,
            reason: "company profile file cannot be read",
            cause,
          }),
      ),
    );
    return { source: path, raw };
  }
  return yield* new ManagedPolicyFileError({
    path: COMPANY_PROFILE_SOURCE,
    reason: "company profile is absent in company mode",
  });
});

/**
 * Load, validate, combine with any system policy, and verify the digest of the company profile.
 * Fails closed on any missing/invalid/unreadable profile, disallowed driver intersection,
 * Connect denial, or digest mismatch.
 */
export const loadCompanyProfileAndMode = Effect.fn("companyProfile.loadCompanyProfileAndMode")(
  function* (
    input: CompanyModeStartInput,
    options?: {
      readonly systemPolicyOverride?: {
        readonly source: string;
        readonly document: ManagedPolicyDocument | undefined;
      };
    },
  ): Effect.fn.Return<
    LoadedCompanyRuntime,
    ManagedPolicyFileError | CompanyModeStartupError,
    FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
  > {
    const trustedLaunch = yield* validateCompanyTrustedLaunchSpec({
      launchCommandPath: input.launchCommandPath,
      launchCommandArgs: input.launchCommandArgs,
      launchEnvironment: input.launchEnvironment,
    });
    const { source, raw } = yield* readCompanyProfileRaw(input);
    const companyDocument = yield* decodeCompanyProfileDocument(raw, source);
    const platform = yield* HostProcess.Platform;

    const systemFound =
      options?.systemPolicyOverride !== undefined
        ? options.systemPolicyOverride
        : yield* readManagedPolicy(platform, [
            ...ManagedProviders.knownDriverLabels().map(({ driver }) => driver),
            "grok",
          ]).pipe(
            Effect.provide(
              layerWindowsRegistry(async () => requireForFfi("ffi-rs") as typeof import("ffi-rs")),
            ),
          );

    const combinedDocument = yield* combineCompanyAndSystemPolicy(
      companyDocument,
      systemFound?.document,
      source,
    );
    const profileDigest = computeCompanyProfileDigest(combinedDocument);
    if (
      input.expectedProfileDigest !== undefined &&
      input.expectedProfileDigest.toLowerCase() !== profileDigest
    ) {
      return yield* new ManagedPolicyFileError({
        path: source,
        reason: `company profile digest mismatch (expected ${input.expectedProfileDigest}, got ${profileDigest})`,
      });
    }

    const effectiveSource =
      systemFound?.document !== undefined ? `${source}+${systemFound.source}` : source;
    const policy = yield* ManagedPolicy.fromDocument(effectiveSource, combinedDocument);

    const canonicalWorkspaceRoot = yield* Effect.try({
      try: () => canonicalizeCompanyPath(input.workspaceRoot),
      catch: () =>
        new ManagedPolicyFileError({
          path: source,
          reason: "Cannot resolve company workspace root",
        }),
    });
    const active: CompanyModeActive = {
      companyId: input.companyId,
      designation: {
        id: input.designationId,
        epoch: input.designationEpoch,
      },
      homeId: input.homeId,
      binding: {
        designation: input.designationId,
        homeId: input.homeId,
      },
      boundProjectId: input.workProjectId ?? null,
      workspaceRoot: canonicalWorkspaceRoot,
      canonicalWorkspaceRoot,
      trustedLaunch,
      profileDigest,
      effectivePolicyDocument: combinedDocument,
      mountDoor: input.mountDoor === true,
      connectorUrl: input.connectorUrl,
      connectorToken: input.connectorToken,
    };

    return { policy, active };
  },
);

const requireForFfi = NodeModule.createRequire(import.meta.url);

/**
 * Combined ManagedPolicy + CompanyMode layer for production server startup.
 *
 * When company mode is ABSENT (Personal Work default), delegates directly to `ManagedPolicy.layer`
 * and provides `INACTIVE_COMPANY_MODE` — zero change outside company mode.
 * When company mode IS active, loads and validates the company profile + system policy fail-closed.
 */
export const layerServerPolicyAndCompanyMode: Layer.Layer<
  ManagedPolicy.ManagedPolicy | CompanyMode,
  ManagedPolicyFileError | CompanyModeStartupError,
  FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
> = Layer.unwrap(
  Effect.gen(function* () {
    const env = yield* HostProcess.Environment;
    const startInput = yield* parseCompanyModeStartInputFromEnv(env);
    if (startInput === null) {
      return Layer.merge(ManagedPolicy.layer, Layer.succeed(CompanyMode, INACTIVE_COMPANY_MODE));
    }
    const loaded = yield* loadCompanyProfileAndMode(startInput);
    yield* Effect.logInfo("Company mode profile loaded.", {
      companyId: loaded.active.companyId,
      designationId: loaded.active.designation.id,
      designationEpoch: loaded.active.designation.epoch,
      homeId: loaded.active.homeId,
      profileDigest: loaded.active.profileDigest,
    });
    return Layer.merge(
      Layer.succeed(ManagedPolicy.ManagedPolicy, loaded.policy),
      Layer.succeed(CompanyMode, CompanyMode.of({ isCompanyMode: true, active: loaded.active })),
    );
  }),
);
