/** Company-mode provider launch guard: restricts runtime to trusted `atum-managed` ACP (§4.3). */
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  COMPANY_MANAGED_DRIVER_KIND,
  COMPANY_MANAGED_INSTANCE_ID,
  CompanyAcpLaunchGuard,
  CompanyAcpLaunchGuardError,
  isForbiddenCompanyInheritedEnvKey,
  makeCompanyAcpLaunchGuard,
  type CompanyAcpTrustedLaunchSpec,
} from "@t3tools/provider-acp/server/adapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { CompanyMode, type CompanyModeActive } from "./companyMode.ts";

export const COMPANY_MANAGED_INSTANCE_BRANDED = ProviderInstanceId.make(
  COMPANY_MANAGED_INSTANCE_ID,
);

export const COMPANY_UNAVAILABLE_PROVIDER_REASON =
  "Only the company-managed ACP provider is available in company mode.";

export function isCompanyAllowedInstance(
  active: CompanyModeActive,
  instanceId: ProviderInstanceId | string,
  driver?: ProviderDriverKind | string,
): boolean {
  if (instanceId !== active.trustedLaunch.instanceId) return false;
  if (driver !== undefined && driver !== active.trustedLaunch.driver) return false;
  return true;
}

/** Restore trusted `atum-managed` ACP fields after policy limits, remove other instances, clear plan defaults. */
export function applyCompanyLaunchSettingsOverlay(
  settings: ServerSettings,
  spec: CompanyAcpTrustedLaunchSpec,
): ServerSettings {
  const existingManaged = settings.providerInstances[COMPANY_MANAGED_INSTANCE_BRANDED];
  const trustedEnv = Object.entries(spec.environment)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([name, value]) => ({
      name,
      value,
      sensitive: false,
    }));

  const existingConfig =
    existingManaged?.config !== null &&
    typeof existingManaged?.config === "object" &&
    !Array.isArray(existingManaged?.config)
      ? (existingManaged.config as Record<string, unknown>)
      : {};

  const trustedInstance: ProviderInstanceConfig = {
    driver: ProviderDriverKind.make(COMPANY_MANAGED_DRIVER_KIND),
    enabled: true,
    ...(existingManaged?.displayName !== undefined
      ? { displayName: existingManaged.displayName }
      : {}),
    config: {
      ...existingConfig,
      source: "local",
      agentId: "",
      commandPath: spec.commandPath,
      commandArgs: [...spec.commandArgs],
    },
    ...(trustedEnv.length > 0 ? { environment: trustedEnv } : {}),
  };

  const nextSettings: Record<string, unknown> = {
    ...settings,
    providerInstances: {
      [COMPANY_MANAGED_INSTANCE_ID]: trustedInstance,
    },
  };

  // Clear plan defaults (§4.3: "plan defaults (process.ts:211) are empty").
  if ("planDefaults" in nextSettings && nextSettings.planDefaults !== undefined) {
    nextSettings.planDefaults = {};
  }
  if ("defaultModelSelection" in nextSettings) {
    nextSettings.defaultModelSelection = null;
  }

  return nextSettings as unknown as ServerSettings;
}

/**
 * Strip `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, and `XDG_*` from the host environment passed into
 * provider layers in company mode (§4.3).
 */
export function sanitizeCompanyProviderHostEnvironment(
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(environment)) {
    if (value === undefined) continue;
    if (isForbiddenCompanyInheritedEnvKey(key)) continue;
    next[key] = value;
  }
  return next;
}

/**
 * Vet settings writes in company mode: disallow adding/enabling any provider instance other than
 * `atum-managed` or tampering with `atum-managed`'s launch fields or environment.
 */
export function vetCompanyProviderSettingsWrite(
  current: ServerSettings,
  next: ServerSettings,
  spec: CompanyAcpTrustedLaunchSpec,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  for (const [instanceId, instance] of Object.entries(next.providerInstances)) {
    if (instanceId !== spec.instanceId) {
      const prev = current.providerInstances[ProviderInstanceId.make(instanceId)];
      if (prev === undefined || JSON.stringify(prev) !== JSON.stringify(instance)) {
        return {
          ok: false,
          reason: `Company mode forbids configuring provider instance "${instanceId}".`,
        };
      }
      if (instance.enabled !== false) {
        return {
          ok: false,
          reason: `Company mode forbids enabling provider instance "${instanceId}".`,
        };
      }
      continue;
    }
    if (instance.driver !== spec.driver) {
      return {
        ok: false,
        reason: `Company mode requires "${spec.instanceId}" to use driver "${spec.driver}".`,
      };
    }
    const cfg =
      instance.config !== null &&
      typeof instance.config === "object" &&
      !Array.isArray(instance.config)
        ? (instance.config as Record<string, unknown>)
        : {};
    if (
      cfg.commandPath !== undefined &&
      cfg.commandPath !== "" &&
      cfg.commandPath !== spec.commandPath
    ) {
      return {
        ok: false,
        reason: `Company mode locks commandPath on "${spec.instanceId}".`,
      };
    }
    if (
      cfg.commandArgs !== undefined &&
      Array.isArray(cfg.commandArgs) &&
      cfg.commandArgs.length > 0 &&
      JSON.stringify(cfg.commandArgs) !== JSON.stringify(spec.commandArgs)
    ) {
      return {
        ok: false,
        reason: `Company mode locks commandArgs on "${spec.instanceId}".`,
      };
    }
  }
  return { ok: true };
}

/** Check before preparing or opening a provider session in `ProviderSessionManager` (§4.3). */
export function assertCompanySessionLaunchAllowed(
  active: CompanyModeActive,
  input: {
    readonly instanceId: ProviderInstanceId | string;
    readonly expectedDriver?: ProviderDriverKind | string | undefined;
    readonly actualDriver?: ProviderDriverKind | string | undefined;
  },
): Effect.Effect<void, CompanyAcpLaunchGuardError> {
  if (input.instanceId !== active.trustedLaunch.instanceId) {
    return Effect.fail(
      new CompanyAcpLaunchGuardError({
        stage: "spawn",
        reason: `instance "${input.instanceId}" is unavailable in company mode; only "${active.trustedLaunch.instanceId}" is permitted`,
      }),
    );
  }
  if (input.expectedDriver !== undefined && input.expectedDriver !== active.trustedLaunch.driver) {
    return Effect.fail(
      new CompanyAcpLaunchGuardError({
        stage: "spawn",
        reason: `driver "${input.expectedDriver}" is unavailable in company mode; only "${active.trustedLaunch.driver}" is permitted`,
      }),
    );
  }
  if (input.actualDriver !== undefined && input.actualDriver !== active.trustedLaunch.driver) {
    return Effect.fail(
      new CompanyAcpLaunchGuardError({
        stage: "spawn",
        reason: `adapter driver "${input.actualDriver}" is unavailable in company mode`,
      }),
    );
  }
  return Effect.void;
}

/**
 * Layer that provides `CompanyAcpLaunchGuard` when `CompanyMode` is active, and leaves it absent
 * in Personal Work mode so ACP adapters run unchanged.
 */
export const layerCompanyAcpLaunchGuardFromMode: Layer.Layer<never, never, CompanyMode> =
  Layer.empty;

export const provideCompanyAcpLaunchGuardIfActive = <A, E, R>(
  layer: Layer.Layer<A, E, R>,
): Layer.Layer<A, E, R | CompanyMode> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const companyMode = yield* CompanyMode;
      if (!companyMode.isCompanyMode || companyMode.active === null) {
        return layer;
      }
      return layer.pipe(
        Layer.provide(
          Layer.succeed(
            CompanyAcpLaunchGuard,
            makeCompanyAcpLaunchGuard(companyMode.active.trustedLaunch),
          ),
        ),
      );
    }),
  );
