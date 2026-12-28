import type { AnyProviderDriver } from "@t3tools/provider-core/server/driver";

import { installAtumAcpRegistryDriver } from "../provider/Drivers/AtumAcpRegistryDriver.ts";
import { installAtumAntigravityDriver } from "../provider/Drivers/AtumAntigravityDriver.ts";
import { installAtumClaudeDriver } from "../provider/Drivers/AtumClaudeDriver.ts";
import { installAtumCodexDriver } from "../provider/Drivers/AtumCodexDriver.ts";
import { installAtumCursorDriver } from "../provider/Drivers/AtumCursorDriver.ts";
import { installAtumKiroDriver } from "../provider/Drivers/AtumKiroDriver.ts";
import { installAtumMuseDriver } from "../provider/Drivers/AtumMuseDriver.ts";
import { installAtumOpenCodeDriver } from "../provider/Drivers/AtumOpenCodeDriver.ts";
import { installAtumPiDriver } from "../provider/Drivers/AtumPiDriver.ts";

/**
 * Installs every Atum driver wrapper onto `BUILT_IN_DRIVERS` during server startup so
 * upstream provider adapters (`ClaudeAdapter.ts`, `CodexAdapter.ts`, `AcpSessionRuntime.ts`,
 * `provider-cursor`, `provider-opencode`, `provider-pi`, `provider-muse`, `provider-kiro`,
 * `AntigravityDriver.ts`) remain byte-identical to `v0.1.17`.
 */
export function installAllAtumDrivers<Env>(drivers: ReadonlyArray<AnyProviderDriver<Env>>): void {
  installAtumKiroDriver(drivers);
  installAtumAntigravityDriver(drivers);
  installAtumAcpRegistryDriver(drivers);
  installAtumClaudeDriver(drivers);
  installAtumCodexDriver(drivers);
  installAtumCursorDriver(drivers);
  installAtumMuseDriver(drivers);
  installAtumOpenCodeDriver(drivers);
  installAtumPiDriver(drivers);
}
