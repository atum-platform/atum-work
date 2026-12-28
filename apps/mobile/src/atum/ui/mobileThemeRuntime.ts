import { createMobileThemeRuntimeOperations as upstreamOperations } from "../../lib/mobileThemeRuntime";

export { getMobileUniwindThemeName } from "../../lib/mobileThemeRuntime";

// Even "unspecified" resets overrideUserInterfaceStyle on every iOS window, including the host.
export function createMobileThemeRuntimeOperations(...args: Parameters<typeof upstreamOperations>) {
  return upstreamOperations(...args).filter(
    (operation) => operation.kind !== "set-appearance-mode",
  );
}
