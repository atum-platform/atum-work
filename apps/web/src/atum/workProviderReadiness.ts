import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { useEffect } from "react";

import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";

export const ATUM_MANAGED_INSTANCE_ID = "atum-managed" as ProviderInstanceId;

/**
 * True when an enabled provider has not yet reached a ready, model-populated state
 * (for example `atum-managed` before ACP discovery populates its catalog).
 */
export function isProviderUnreadyForColdOpen(provider: ServerProvider): boolean {
  if (!provider.enabled || provider.availability === "unavailable") return false;
  if (
    provider.auth.status === "unauthenticated" &&
    provider.instanceId !== ATUM_MANAGED_INSTANCE_ID
  ) {
    return false;
  }
  // A live probe that already confirmed a non-managed CLI is missing does not need an immediate retry.
  if (
    !provider.installed &&
    (provider as ServerProvider & { readonly freshness?: "cached" | "live" }).freshness ===
      "live" &&
    provider.status === "error" &&
    provider.instanceId !== ATUM_MANAGED_INSTANCE_ID
  ) {
    return false;
  }
  const hasBuiltInModels = provider.models.some((model) => !model.isCustom);
  return provider.status !== "ready" || !hasBuiltInModels;
}

export type ColdOpenProviderRefreshPlan =
  | { readonly kind: "none" }
  | { readonly kind: "all" }
  | { readonly kind: "instances"; readonly instanceIds: ReadonlyArray<ProviderInstanceId> };

export function planColdOpenProviderRefresh(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly activeInstanceId?: ProviderInstanceId | null;
}): ColdOpenProviderRefreshPlan {
  if (input.providers.length === 0) return { kind: "all" };
  const targets: ProviderInstanceId[] = [];
  const seen = new Set<ProviderInstanceId>();
  const add = (provider: ServerProvider | undefined) => {
    if (!provider || seen.has(provider.instanceId) || !isProviderUnreadyForColdOpen(provider)) {
      return;
    }
    seen.add(provider.instanceId);
    targets.push(provider.instanceId);
  };
  add(input.providers.find((provider) => provider.instanceId === ATUM_MANAGED_INSTANCE_ID));
  if (input.activeInstanceId) {
    add(input.providers.find((provider) => provider.instanceId === input.activeInstanceId));
  }
  for (const provider of input.providers) {
    add(provider);
  }
  return targets.length > 0 ? { kind: "instances", instanceIds: targets } : { kind: "none" };
}

const attemptedColdOpenRefreshes = new Set<string>();

function refreshKey(environmentId: EnvironmentId, instanceId: ProviderInstanceId | "*"): string {
  return `${environmentId}\u0000${instanceId}`;
}

export function claimColdOpenProviderRefreshKeys(input: {
  readonly environmentId: EnvironmentId;
  readonly plan: ColdOpenProviderRefreshPlan;
  readonly attempted?: Set<string>;
}): ReadonlyArray<{ readonly instanceId?: ProviderInstanceId }> {
  const attempted = input.attempted ?? attemptedColdOpenRefreshes;
  if (input.plan.kind === "none") return [];
  if (input.plan.kind === "all") {
    const key = refreshKey(input.environmentId, "*");
    if (attempted.has(key)) return [];
    attempted.add(key);
    return [{}];
  }
  const claimed: Array<{ readonly instanceId: ProviderInstanceId }> = [];
  for (const instanceId of input.plan.instanceIds) {
    const key = refreshKey(input.environmentId, instanceId);
    if (attempted.has(key)) continue;
    attempted.add(key);
    claimed.push({ instanceId });
  }
  return claimed;
}

export function resetColdOpenProviderRefreshDeduperForTests(): void {
  attemptedColdOpenRefreshes.clear();
}

/**
 * Triggers a one-time, deduplicated `server.refreshProviders` on cold open in Work
 * whenever enabled providers (especially `atum-managed` or the active thread's provider)
 * have not yet reported a ready, populated catalog.
 */
export function useWorkColdOpenProviderRefresh(input: {
  readonly enabled: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly connected?: boolean;
  readonly providers: ReadonlyArray<ServerProvider> | null;
  readonly activeInstanceId?: ProviderInstanceId | null;
}) {
  const canOperate = useEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope);
  const canRefresh =
    useAtomValue(serverEnvironment.refreshProviders.permissionAtom(input.environmentId)) &&
    canOperate;
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes unready providers once on cold open so Work never stays stuck on a pre-discovery snapshot
  useEffect(() => {
    if (
      !input.enabled ||
      input.environmentId === null ||
      input.connected === false ||
      input.providers === null ||
      !canRefresh
    ) {
      return;
    }
    const plan = planColdOpenProviderRefresh({
      providers: input.providers,
      activeInstanceId: input.activeInstanceId ?? null,
    });
    const requests = claimColdOpenProviderRefreshKeys({
      environmentId: input.environmentId,
      plan,
    });
    for (const request of requests) {
      void refreshProviders({ environmentId: input.environmentId, input: request });
    }
  }, [
    canRefresh,
    input.activeInstanceId,
    input.connected,
    input.enabled,
    input.environmentId,
    input.providers,
    refreshProviders,
  ]);
}
