import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";

import {
  presentThreadShell as upstreamPresentThreadShell,
  type EnvironmentThreadShell as UpstreamEnvironmentThreadShell,
} from "./models.ts";

export * from "./models.ts";

export interface EnvironmentThreadShell extends UpstreamEnvironmentThreadShell {
  readonly providerFallbackOrder?: OrchestrationV2ThreadShell["providerFallbackOrder"];
  readonly providerFallbackState?: OrchestrationV2ThreadShell["providerFallbackState"];
}

export function presentThreadShell(
  thread: Parameters<typeof upstreamPresentThreadShell>[0],
  context?: Parameters<typeof upstreamPresentThreadShell>[1],
): EnvironmentThreadShell {
  const base = upstreamPresentThreadShell(thread, context);
  const raw = thread as typeof thread & {
    readonly providerFallbackOrder?: OrchestrationV2ThreadShell["providerFallbackOrder"];
    readonly providerFallbackState?: OrchestrationV2ThreadShell["providerFallbackState"];
  };
  return {
    ...base,
    ...(raw.providerFallbackOrder === undefined
      ? {}
      : { providerFallbackOrder: raw.providerFallbackOrder }),
    ...(raw.providerFallbackState === undefined
      ? {}
      : { providerFallbackState: raw.providerFallbackState }),
  };
}
