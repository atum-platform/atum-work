import type * as Layer from "effect/Layer";

import type * as KeybindingsModule from "../keybindings.ts";

export const ATUM_MODE_TOGGLE_COMMAND = "atum.mode.toggle" as const;

/**
 * Keeps upstream `Keybindings` wire payloads 100% schema-valid against `v0.1.17`
 * `STATIC_KEYBINDING_COMMANDS`; the web client merges `atum.mode.toggle` locally via
 * `apps/web/src/atum/overrides/keybindings.ts`.
 */
export const wrapKeybindingsForAtum = <E, R>(
  baseLayer: Layer.Layer<KeybindingsModule.Keybindings, E, R>,
): Layer.Layer<KeybindingsModule.Keybindings, E, R> => baseLayer;
