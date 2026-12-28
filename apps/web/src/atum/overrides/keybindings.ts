import type { KeybindingCommand, KeybindingRule, ResolvedKeybindingsConfig } from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import * as UpstreamKeybindings from "@t3tools/shared/keybindings";

export * from "@t3tools/shared/keybindings";

const ATUM_MODE_TOGGLE_COMMAND = "atum.mode.toggle" as unknown as KeybindingCommand;

const ATUM_MODE_TOGGLE_RULE: KeybindingRule = {
  key: "mod+shift+m",
  command: ATUM_MODE_TOGGLE_COMMAND,
  when: "atumWorkBuild",
};

const ATUM_MODE_TOGGLE_COMPILED =
  UpstreamKeybindings.compileResolvedKeybindingRule(ATUM_MODE_TOGGLE_RULE);

const insertIndex = UpstreamKeybindings.DEFAULT_KEYBINDINGS.findIndex(
  (rule) => rule.command === "modelPicker.toggle",
);

export const DEFAULT_KEYBINDINGS: ReadonlyArray<KeybindingRule> =
  insertIndex >= 0
    ? [
        ...UpstreamKeybindings.DEFAULT_KEYBINDINGS.slice(0, insertIndex + 1),
        ATUM_MODE_TOGGLE_RULE,
        ...UpstreamKeybindings.DEFAULT_KEYBINDINGS.slice(insertIndex + 1),
      ]
    : [...UpstreamKeybindings.DEFAULT_KEYBINDINGS, ATUM_MODE_TOGGLE_RULE];

export const DEFAULT_RESOLVED_KEYBINDINGS: ResolvedKeybindingsConfig =
  UpstreamKeybindings.compileResolvedKeybindingsConfig(DEFAULT_KEYBINDINGS);

export function mergeWithDefaultKeybindings(
  overrides: ResolvedKeybindingsConfig,
): ResolvedKeybindingsConfig {
  const merged = UpstreamKeybindings.mergeWithDefaultKeybindings(overrides);
  if (
    ATUM_MODE_TOGGLE_COMPILED === null ||
    merged.some((entry) => entry.command === ATUM_MODE_TOGGLE_COMMAND)
  ) {
    return merged;
  }
  const idx = merged.findIndex((entry) => entry.command === "modelPicker.toggle");
  return idx >= 0
    ? [...merged.slice(0, idx + 1), ATUM_MODE_TOGGLE_COMPILED, ...merged.slice(idx + 1)]
    : [...merged, ATUM_MODE_TOGGLE_COMPILED];
}

// Let upstream compress its own defaults. Keep the original rules whenever re-inserting
// the Work shortcut would change precedence or lose a custom binding.
export function extractKeybindingOverrides(
  resolved: ResolvedKeybindingsConfig,
): ResolvedKeybindingsConfig {
  const stock = resolved.filter((rule) => rule.command !== ATUM_MODE_TOGGLE_COMMAND);
  const overrides = UpstreamKeybindings.extractKeybindingOverrides(stock);
  if (overrides === stock) return resolved;
  return Equal.equals(mergeWithDefaultKeybindings(overrides), resolved) ? overrides : resolved;
}
