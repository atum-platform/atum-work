import { ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const AtumSurfaceMode = Schema.Literals(["work", "code"]);
export type AtumSurfaceMode = typeof AtumSurfaceMode.Type;

/** One Codex context entry; count UTF-8 bytes, including non-ASCII text. */
export const AgentInstructions = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter(
      (text) =>
        new TextEncoder().encode(text).length < 4_000 ||
        "Agent instructions must be under 4,000 UTF-8 bytes",
    ),
  ),
);
export type AgentInstructions = typeof AgentInstructions.Type;

export const AtumWorkProjectSettingsOverrides = Schema.Struct({
  agentInstructions: Schema.optionalKey(AgentInstructions),
  atumSurfaceMode: Schema.optionalKey(AtumSurfaceMode),
});
export type AtumWorkProjectSettingsOverrides = typeof AtumWorkProjectSettingsOverrides.Type;

export const AtumWorkSettings = Schema.Struct({
  agentInstructions: AgentInstructions.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  atumSurfaceMode: AtumSurfaceMode.pipe(Schema.withDecodingDefault(Effect.succeed("work"))),
  providerFallbackOrder: Schema.Array(ProviderInstanceId).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  projectSettingsOverrides: Schema.Record(ProjectId, AtumWorkProjectSettingsOverrides).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
});
export type AtumWorkSettings = typeof AtumWorkSettings.Type;

export const DEFAULT_ATUM_WORK_SETTINGS: AtumWorkSettings =
  Schema.decodeUnknownSync(AtumWorkSettings)({});

export const AtumWorkSettingsPatch = Schema.Struct({
  agentInstructions: Schema.optionalKey(AgentInstructions),
  atumSurfaceMode: Schema.optionalKey(AtumSurfaceMode),
  providerFallbackOrder: Schema.optionalKey(Schema.Array(ProviderInstanceId)),
  projectSettingsOverrides: Schema.optionalKey(
    Schema.Record(ProjectId, Schema.NullOr(AtumWorkProjectSettingsOverrides)),
  ),
});
export type AtumWorkSettingsPatch = typeof AtumWorkSettingsPatch.Type;

export class AtumWorkSettingsError extends Schema.TaggedError<AtumWorkSettingsError>()(
  "AtumWorkSettingsError",
  {
    settingsPath: Schema.String,
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface ResolvedAtumWorkProjectSettings {
  readonly agentInstructions: string;
  readonly atumSurfaceMode: AtumSurfaceMode;
  readonly providerFallbackOrder: ReadonlyArray<ProviderInstanceId>;
}

export function resolveAtumWorkProjectSettings(
  settings: AtumWorkSettings,
  projectId: ProjectId | null,
): ResolvedAtumWorkProjectSettings {
  const override = projectId === null ? undefined : settings.projectSettingsOverrides[projectId];
  return {
    agentInstructions:
      override?.agentInstructions !== undefined
        ? override.agentInstructions
        : settings.agentInstructions,
    atumSurfaceMode:
      override?.atumSurfaceMode !== undefined ? override.atumSurfaceMode : settings.atumSurfaceMode,
    providerFallbackOrder: settings.providerFallbackOrder,
  };
}

export function applyAtumWorkSettingsPatch(
  current: AtumWorkSettings,
  patch: AtumWorkSettingsPatch,
): AtumWorkSettings {
  let projectSettingsOverrides = current.projectSettingsOverrides;
  if (patch.projectSettingsOverrides !== undefined) {
    const nextOverrides: Record<string, AtumWorkProjectSettingsOverrides> = {
      ...current.projectSettingsOverrides,
    };
    for (const [projectId, entry] of Object.entries(patch.projectSettingsOverrides)) {
      if (entry === null) {
        delete nextOverrides[projectId];
      } else {
        const merged: {
          agentInstructions?: string;
          atumSurfaceMode?: AtumSurfaceMode;
        } = { ...nextOverrides[projectId] };
        if (Object.hasOwn(entry, "agentInstructions")) {
          if (entry.agentInstructions === undefined) {
            delete merged.agentInstructions;
          } else {
            merged.agentInstructions = entry.agentInstructions;
          }
        }
        if (Object.hasOwn(entry, "atumSurfaceMode")) {
          if (entry.atumSurfaceMode === undefined) {
            delete merged.atumSurfaceMode;
          } else {
            merged.atumSurfaceMode = entry.atumSurfaceMode;
          }
        }
        if (Object.keys(merged).length === 0) {
          delete nextOverrides[projectId];
        } else {
          nextOverrides[projectId] = merged;
        }
      }
    }
    projectSettingsOverrides = nextOverrides as AtumWorkSettings["projectSettingsOverrides"];
  }

  return {
    agentInstructions:
      patch.agentInstructions !== undefined ? patch.agentInstructions : current.agentInstructions,
    atumSurfaceMode:
      patch.atumSurfaceMode !== undefined ? patch.atumSurfaceMode : current.atumSurfaceMode,
    providerFallbackOrder:
      patch.providerFallbackOrder !== undefined
        ? patch.providerFallbackOrder
        : current.providerFallbackOrder,
    projectSettingsOverrides,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isSurfaceMode = (value: unknown): value is AtumSurfaceMode =>
  value === "work" || value === "code";

const isValidAgentInstructions = Schema.is(AgentInstructions);

/**
 * Extracts legacy Work settings keys from a raw `settings.json` object (pre-Wave-8 upgrades
 * from `Work 0.1.58` and earlier) so upgrading users lose zero settings.
 */
export function extractLegacyWorkSettingsFromRawServerSettings(
  raw: unknown,
): AtumWorkSettingsPatch | null {
  if (!isRecord(raw)) return null;
  let found = false;
  let agentInstructions: string | undefined;
  let atumSurfaceMode: AtumSurfaceMode | undefined;
  let providerFallbackOrder: ReadonlyArray<ProviderInstanceId> | undefined;
  let projectSettingsOverrides: Record<ProjectId, AtumWorkProjectSettingsOverrides> | undefined;

  if (typeof raw.agentInstructions === "string" && isValidAgentInstructions(raw.agentInstructions)) {
    agentInstructions = raw.agentInstructions;
    found = true;
  }
  if (isSurfaceMode(raw.atumSurfaceMode)) {
    atumSurfaceMode = raw.atumSurfaceMode;
    found = true;
  }
  if (
    Array.isArray(raw.providerFallbackOrder) &&
    raw.providerFallbackOrder.every((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
  ) {
    providerFallbackOrder = raw.providerFallbackOrder.map((entry) =>
      ProviderInstanceId.make(entry),
    );
    found = true;
  }
  if (isRecord(raw.projectSettingsOverrides)) {
    const overrides: Record<string, AtumWorkProjectSettingsOverrides> = {};
    for (const [projectId, entry] of Object.entries(raw.projectSettingsOverrides)) {
      if (!isRecord(entry) || projectId.trim().length === 0) continue;
      const next: {
        agentInstructions?: string;
        atumSurfaceMode?: AtumSurfaceMode;
      } = {};
      if (
        typeof entry.agentInstructions === "string" &&
        isValidAgentInstructions(entry.agentInstructions)
      ) {
        next.agentInstructions = entry.agentInstructions;
      }
      if (isSurfaceMode(entry.atumSurfaceMode)) {
        next.atumSurfaceMode = entry.atumSurfaceMode;
      }
      if (Object.keys(next).length > 0) {
        overrides[projectId] = next;
        found = true;
      }
    }
    if (Object.keys(overrides).length > 0) {
      projectSettingsOverrides = overrides as Record<ProjectId, AtumWorkProjectSettingsOverrides>;
    }
  }

  if (!found) return null;
  return {
    ...(agentInstructions === undefined ? {} : { agentInstructions }),
    ...(atumSurfaceMode === undefined ? {} : { atumSurfaceMode }),
    ...(providerFallbackOrder === undefined ? {} : { providerFallbackOrder }),
    ...(projectSettingsOverrides === undefined ? {} : { projectSettingsOverrides }),
  };
}
