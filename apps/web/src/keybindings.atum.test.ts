import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { assert, it } from "vite-plus/test";

import { resolveShortcutCommand } from "./keybindings";

it("reserves the mode chord only in the Atum shortcut context", () => {
  const event = { key: "m", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true };
  assert.equal(
    resolveShortcutCommand(event, DEFAULT_RESOLVED_KEYBINDINGS, {
      platform: "MacIntel",
      context: { atumWorkBuild: false },
    }),
    "modelPicker.toggle",
  );
  assert.equal(
    resolveShortcutCommand(event, DEFAULT_RESOLVED_KEYBINDINGS, {
      platform: "MacIntel",
      context: { atumWorkBuild: true },
    }),
    "atum.mode.toggle",
  );
});
