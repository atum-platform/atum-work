/**
 * CompanyAcpLaunchGuard - fail-closed ACP spawn/restart/load/resume launch verification
 * for REQ-SPACE-WORK-SPLIT-01 Phase 2 Wave W1a (§4.3).
 *
 * Absent this service in the Effect context (Personal Work default), ACP adapters and
 * runtimes execute their upstream behavior unchanged.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const COMPANY_MANAGED_INSTANCE_ID = "atum-managed";
export const COMPANY_MANAGED_DRIVER_KIND = "acpRegistry";

/** Variables that must never be inherited into a company-mode provider child process (§4.3). */
export const COMPANY_FORBIDDEN_INHERITED_ENV_EXACT: ReadonlySet<string> = new Set([
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
  "T3CODE_CODEX_LAUNCH_ARGS",
]);

export function isForbiddenCompanyInheritedEnvKey(name: string): boolean {
  const upper = name.toUpperCase();
  return COMPANY_FORBIDDEN_INHERITED_ENV_EXACT.has(upper) || upper.startsWith("XDG_");
}

export interface CompanyAcpTrustedLaunchSpec {
  readonly instanceId: typeof COMPANY_MANAGED_INSTANCE_ID;
  readonly driver: typeof COMPANY_MANAGED_DRIVER_KIND;
  readonly commandPath: string;
  readonly commandArgs: ReadonlyArray<string>;
  readonly environment: Readonly<Record<string, string>>;
}

export interface CompanyAcpEffectiveLaunch {
  readonly stage: "adapter_create" | "spawn" | "restart" | "load" | "resume" | "runtime_spawn";
  readonly instanceId?: string | undefined;
  readonly driver?: string | undefined;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string | undefined>> | undefined;
  readonly extendEnv: boolean;
}

export class CompanyAcpLaunchGuardError extends Schema.TaggedError<CompanyAcpLaunchGuardError>()(
  "CompanyAcpLaunchGuardError",
  {
    stage: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Company launch guard refused ACP ${this.stage}: ${this.reason}`;
  }
}

export interface CompanyAcpLaunchGuardShape {
  readonly spec: CompanyAcpTrustedLaunchSpec;
  readonly verifyInstance: (input: {
    readonly stage: CompanyAcpEffectiveLaunch["stage"];
    readonly instanceId: string;
    readonly driver?: string | undefined;
  }) => Effect.Effect<void, CompanyAcpLaunchGuardError>;
  readonly verifyEffectiveLaunch: (
    launch: CompanyAcpEffectiveLaunch,
  ) => Effect.Effect<void, CompanyAcpLaunchGuardError>;
}

export class CompanyAcpLaunchGuard extends Context.Service<
  CompanyAcpLaunchGuard,
  CompanyAcpLaunchGuardShape
>()("@t3tools/provider-acp/server/companyLaunchGuard/CompanyAcpLaunchGuard") {}

function argsEqualByValue(actual: ReadonlyArray<string>, expected: ReadonlyArray<string>): boolean {
  if (actual.length !== expected.length) return false;
  for (let index = 0; index < expected.length; index += 1) {
    if (actual[index] !== expected[index]) return false;
  }
  return true;
}

function normalizedEnvEntries(
  env: Readonly<Record<string, string | undefined>> | undefined,
): Array<readonly [string, string]> {
  if (env === undefined) return [];
  const entries: Array<readonly [string, string]> = [];
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      entries.push([key, value] as const);
    }
  }
  entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return entries;
}

export function verifyCompanyAcpLaunchAgainstSpec(
  spec: CompanyAcpTrustedLaunchSpec,
  launch: CompanyAcpEffectiveLaunch,
): CompanyAcpLaunchGuardError | null {
  if (launch.instanceId !== undefined && launch.instanceId !== spec.instanceId) {
    return new CompanyAcpLaunchGuardError({
      stage: launch.stage,
      reason: `instance "${launch.instanceId}" is not the trusted company instance "${spec.instanceId}"`,
    });
  }
  if (launch.driver !== undefined && launch.driver !== spec.driver) {
    return new CompanyAcpLaunchGuardError({
      stage: launch.stage,
      reason: `driver "${launch.driver}" is not "${spec.driver}"`,
    });
  }
  if (launch.extendEnv !== false) {
    return new CompanyAcpLaunchGuardError({
      stage: launch.stage,
      reason: "company mode requires extendEnv=false (parent environment inheritance is forbidden)",
    });
  }
  if (launch.command !== spec.commandPath) {
    return new CompanyAcpLaunchGuardError({
      stage: launch.stage,
      reason: `command "${launch.command}" does not match trusted company command`,
    });
  }
  if (!argsEqualByValue(launch.args, spec.commandArgs)) {
    return new CompanyAcpLaunchGuardError({
      stage: launch.stage,
      reason: "command arguments do not match trusted company arguments",
    });
  }
  const actualEnv = normalizedEnvEntries(launch.env);
  const expectedEnv = normalizedEnvEntries(spec.environment);
  for (const [key] of actualEnv) {
    if (isForbiddenCompanyInheritedEnvKey(key)) {
      return new CompanyAcpLaunchGuardError({
        stage: launch.stage,
        reason: `forbidden inherited environment variable "${key}" is present`,
      });
    }
  }
  if (actualEnv.length !== expectedEnv.length) {
    return new CompanyAcpLaunchGuardError({
      stage: launch.stage,
      reason: `environment variable set (${actualEnv.length}) does not match trusted company environment (${expectedEnv.length})`,
    });
  }
  for (let index = 0; index < expectedEnv.length; index += 1) {
    const [actualKey, actualVal] = actualEnv[index]!;
    const [expectedKey, expectedVal] = expectedEnv[index]!;
    if (actualKey !== expectedKey || actualVal !== expectedVal) {
      return new CompanyAcpLaunchGuardError({
        stage: launch.stage,
        reason: `environment mismatch at "${actualKey}"`,
      });
    }
  }
  return null;
}

export function makeCompanyAcpLaunchGuard(
  spec: CompanyAcpTrustedLaunchSpec,
): CompanyAcpLaunchGuardShape {
  return CompanyAcpLaunchGuard.of({
    spec,
    verifyInstance: Effect.fn("CompanyAcpLaunchGuard.verifyInstance")(function* ({
      stage,
      instanceId,
      driver,
    }) {
      if (instanceId !== spec.instanceId) {
        return yield* new CompanyAcpLaunchGuardError({
          stage,
          reason: `instance "${instanceId}" is unavailable in company mode`,
        });
      }
      if (driver !== undefined && driver !== spec.driver) {
        return yield* new CompanyAcpLaunchGuardError({
          stage,
          reason: `driver "${driver}" is unavailable in company mode`,
        });
      }
    }),
    verifyEffectiveLaunch: Effect.fn("CompanyAcpLaunchGuard.verifyEffectiveLaunch")(
      function* (launch) {
        const failure = verifyCompanyAcpLaunchAgainstSpec(spec, launch);
        if (failure !== null) {
          return yield* failure;
        }
      },
    ),
  });
}

export const layerCompanyAcpLaunchGuard = (
  spec: CompanyAcpTrustedLaunchSpec,
): Layer.Layer<CompanyAcpLaunchGuard> =>
  Layer.succeed(CompanyAcpLaunchGuard, makeCompanyAcpLaunchGuard(spec));

export const verifyOptionalCompanyAcpLaunch = (
  launch: CompanyAcpEffectiveLaunch,
): Effect.Effect<void, CompanyAcpLaunchGuardError> =>
  Effect.serviceOption(CompanyAcpLaunchGuard).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (guard) => guard.verifyEffectiveLaunch(launch),
      }),
    ),
  );
