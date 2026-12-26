import type { KeybindingCommand } from "@t3tools/contracts";

import * as DispatcherModule from "../../shortcuts/dispatcher";

export const runCommand: (command: KeybindingCommand) => boolean = (
  DispatcherModule as unknown as {
    readonly runCommand: (command: KeybindingCommand) => boolean;
  }
).runCommand;
