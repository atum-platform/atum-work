import type { KeybindingRule, ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { compileResolvedKeybindingRule } from "@t3tools/shared/keybindings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as KeybindingsModule from "../keybindings.ts";

export const ATUM_DEFAULT_KEYBINDING_RULES: ReadonlyArray<KeybindingRule> = [
  { key: "mod+shift+m", command: "atum.mode.toggle", when: "atumWorkBuild" },
];

const ATUM_COMPILED_DEFAULT_KEYBINDINGS: ResolvedKeybindingsConfig =
  ATUM_DEFAULT_KEYBINDING_RULES.flatMap((rule) => {
    const compiled = compileResolvedKeybindingRule(rule);
    return compiled === null ? [] : [compiled];
  });

const withAtumDefaultKeybindings = (
  keybindings: ResolvedKeybindingsConfig,
): ResolvedKeybindingsConfig => {
  const existingCommands = new Set(keybindings.map((entry) => entry.command));
  const additions = ATUM_COMPILED_DEFAULT_KEYBINDINGS.filter(
    (entry) => !existingCommands.has(entry.command),
  );
  return additions.length === 0 ? keybindings : [...keybindings, ...additions];
};

const overlayState = (
  state: KeybindingsModule.KeybindingsConfigState,
): KeybindingsModule.KeybindingsConfigState => ({
  ...state,
  keybindings: withAtumDefaultKeybindings(state.keybindings),
});

const overlayEvent = (
  event: KeybindingsModule.KeybindingsChangeEvent,
): KeybindingsModule.KeybindingsChangeEvent => ({
  ...event,
  keybindings: withAtumDefaultKeybindings(event.keybindings),
});

/**
 * Ensures Atum's `atum.mode.toggle` default shortcut is present in resolved server keybindings
 * while keeping upstream `packages/shared/src/keybindings.ts` byte-identical to `v0.1.17`.
 */
export const wrapKeybindingsForAtum = <E, R>(
  baseLayer: Layer.Layer<KeybindingsModule.Keybindings, E, R>,
): Layer.Layer<KeybindingsModule.Keybindings, E, R> =>
  Layer.effect(
    KeybindingsModule.Keybindings,
    Effect.map(KeybindingsModule.Keybindings, (base) =>
      KeybindingsModule.Keybindings.of({
        ...base,
        loadConfigState: Effect.map(base.loadConfigState, overlayState),
        getSnapshot: Effect.map(base.getSnapshot, overlayState),
        upsertKeybindingRule: (rule) => Effect.map(base.upsertKeybindingRule(rule), overlayState),
        removeKeybindingRule: (rule) => Effect.map(base.removeKeybindingRule(rule), overlayState),
        streamChanges: Stream.map(base.streamChanges, overlayEvent),
        subscribeChanges: Effect.map(base.subscribeChanges, (stream) =>
          Stream.map(stream, overlayEvent),
        ),
      }),
    ),
  ).pipe(Layer.provide(baseLayer));
