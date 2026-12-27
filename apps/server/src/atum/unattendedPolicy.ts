import type { ProviderDriverKind } from "@t3tools/contracts";

import { antigravityUnattendedVersionRefusal } from "../provider/Drivers/AtumAntigravityAcpSupport.ts";

export function unattendedProviderRefusal(
  driver: ProviderDriverKind | undefined,
  version?: string | null,
): string | undefined {
  switch (driver) {
    case "claudeAgent":
    case "codex":
      return undefined;
    case "antigravity":
      return version != null && version.trim().length > 0
        ? antigravityUnattendedVersionRefusal(version)
        : undefined;
    case undefined:
      return "Unattended launches require a known provider with verified isolation (Claude, Codex, or Antigravity).";
    default:
      return `Unattended launches are not supported for provider '${driver}' because verified isolation is not implemented for it.`;
  }
}
