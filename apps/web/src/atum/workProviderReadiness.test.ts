import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  ATUM_MANAGED_INSTANCE_ID,
  claimColdOpenProviderRefreshKeys,
  isProviderUnreadyForColdOpen,
  planColdOpenProviderRefresh,
  resetColdOpenProviderRefreshDeduperForTests,
} from "./workProviderReadiness";

function makeProvider(
  overrides: Omit<Partial<ServerProvider>, "instanceId"> & { instanceId: string },
): ServerProvider {
  const { instanceId, ...rest } = overrides;
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("acpRegistry"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-08T12:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...rest,
  };
}

describe("workProviderReadiness", () => {
  beforeEach(() => {
    resetColdOpenProviderRefreshDeduperForTests();
  });

  it("flags enabled atum-managed with empty catalog or non-ready status for cold-open refresh", () => {
    const preDiscoveryAtum = makeProvider({
      instanceId: ATUM_MANAGED_INSTANCE_ID,
      status: "ready",
      models: [],
      ...({ freshness: "live" } as Partial<ServerProvider>),
    });
    const warningAtum = makeProvider({
      instanceId: ATUM_MANAGED_INSTANCE_ID,
      status: "warning",
      models: [
        { slug: "atum-managed:nguyet-thuc", name: "GPT-6 Luna", isCustom: false, capabilities: {} },
      ],
    });
    const readyAtum = makeProvider({
      instanceId: ATUM_MANAGED_INSTANCE_ID,
      status: "ready",
      models: [
        { slug: "atum-managed:nguyet-thuc", name: "GPT-6 Luna", isCustom: false, capabilities: {} },
      ],
    });

    expect(isProviderUnreadyForColdOpen(preDiscoveryAtum)).toBe(true);
    expect(isProviderUnreadyForColdOpen(warningAtum)).toBe(true);
    expect(isProviderUnreadyForColdOpen(readyAtum)).toBe(false);
  });

  it("skips disabled, unavailable, signed-out non-managed, and confirmed-missing CLIs", () => {
    expect(
      isProviderUnreadyForColdOpen(
        makeProvider({
          instanceId: "codex",
          driver: ProviderDriverKind.make("codex"),
          enabled: false,
          status: "disabled",
        }),
      ),
    ).toBe(false);

    expect(
      isProviderUnreadyForColdOpen(
        makeProvider({
          instanceId: "codex",
          driver: ProviderDriverKind.make("codex"),
          status: "warning",
          auth: { status: "unauthenticated" },
        }),
      ),
    ).toBe(false);

    expect(
      isProviderUnreadyForColdOpen(
        makeProvider({
          instanceId: "claudeAgent",
          driver: ProviderDriverKind.make("claudeAgent"),
          installed: false,
          status: "error",
          ...({ freshness: "live" } as Partial<ServerProvider>),
        }),
      ),
    ).toBe(false);
  });

  it("prioritizes atum-managed and the active thread provider and deduplicates across renders", () => {
    const envId = EnvironmentId.make("env-local");
    const codex = makeProvider({
      instanceId: "codex",
      driver: ProviderDriverKind.make("codex"),
      status: "warning",
      models: [],
    });
    const antigravity = makeProvider({
      instanceId: "antigravity",
      driver: ProviderDriverKind.make("antigravity"),
      status: "warning",
      models: [],
    });
    const atum = makeProvider({
      instanceId: ATUM_MANAGED_INSTANCE_ID,
      status: "ready",
      models: [],
    });

    const plan = planColdOpenProviderRefresh({
      providers: [codex, antigravity, atum],
      activeInstanceId: antigravity.instanceId,
    });
    expect(plan).toEqual({
      kind: "instances",
      instanceIds: [atum.instanceId, antigravity.instanceId, codex.instanceId],
    });

    expect(claimColdOpenProviderRefreshKeys({ environmentId: envId, plan })).toEqual([
      { instanceId: atum.instanceId },
      { instanceId: antigravity.instanceId },
      { instanceId: codex.instanceId },
    ]);
    // Subsequent renders for the same environment/instances must not re-fire RPCs.
    expect(claimColdOpenProviderRefreshKeys({ environmentId: envId, plan })).toEqual([]);
  });

  it("requests a full refresh once when the provider list is completely empty", () => {
    const envId = EnvironmentId.make("env-empty");
    const plan = planColdOpenProviderRefresh({ providers: [] });
    expect(plan).toEqual({ kind: "all" });
    expect(claimColdOpenProviderRefreshKeys({ environmentId: envId, plan })).toEqual([{}]);
    expect(claimColdOpenProviderRefreshKeys({ environmentId: envId, plan })).toEqual([]);
  });
});
