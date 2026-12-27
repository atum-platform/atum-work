import type { KeybindingRule } from "@t3tools/contracts";
import * as UpstreamKeybindings from "@t3tools/shared/keybindings";

export * from "@t3tools/shared/keybindings";

const ATUM_MODE_TOGGLE_RULE: KeybindingRule = {
  key: "mod+shift+m",
  command: "atum.mode.toggle",
  when: "atumWorkBuild",
};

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

export const DEFAULT_RESOLVED_KEYBINDINGS =
  UpstreamKeybindings.compileResolvedKeybindingsConfig(DEFAULT_KEYBINDINGS);
