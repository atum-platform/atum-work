import { EnvironmentId, ProviderDriverKind, type ServerProvider } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";

const state = vi.hoisted(() => ({
  canRefresh: true,
  calls: [] as Array<{ environmentId: EnvironmentId; input: unknown }>,
}));

vi.mock(import("~/state/server"), () => ({
  serverEnvironment: {
    refreshProviders: {
      permissionAtom: () => Atom.make(state.canRefresh),
    },
  } as never,
}));

vi.mock(import("~/state/use-atom-command"), () => ({
  useAtomCommand: (() => async (request: { environmentId: EnvironmentId; input: unknown }) => {
    state.calls.push(request);
    return AsyncResult.success({ providers: [] });
  }) as never,
}));

import {
  ATUM_MANAGED_INSTANCE_ID,
  resetColdOpenProviderRefreshDeduperForTests,
  useWorkColdOpenProviderRefresh,
} from "./workProviderReadiness";

function Harness(props: Parameters<typeof useWorkColdOpenProviderRefresh>[0]) {
  useWorkColdOpenProviderRefresh(props);
  return null;
}

function withReadinessFixture(canRefresh = true): Disposable {
  state.canRefresh = canRefresh;
  state.calls = [];
  resetColdOpenProviderRefreshDeduperForTests();
  return {
    [Symbol.dispose]() {
      state.canRefresh = true;
      state.calls = [];
      resetColdOpenProviderRefreshDeduperForTests();
    },
  };
}

const makeAtum = (overrides: Partial<ServerProvider> = {}): ServerProvider => ({
  instanceId: ATUM_MANAGED_INSTANCE_ID,
  driver: ProviderDriverKind.make("acpRegistry"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "unknown" },
  checkedAt: "2026-12-08T12:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  ...overrides,
});

describe("useWorkColdOpenProviderRefresh", () => {
  it("refreshes an unpopulated atum-managed provider once on cold open without spamming on rerender", async () => {
    using _fixture = withReadinessFixture(true);
    const environmentId = EnvironmentId.make("env-work");
    const unready = [makeAtum({ models: [] })];

    await using screen = await render(
      <Harness enabled environmentId={environmentId} connected providers={unready} />,
      { router: false },
    );

    await vi.waitFor(() => {
      expect(state.calls).toEqual([
        { environmentId, input: { instanceId: ATUM_MANAGED_INSTANCE_ID } },
      ]);
    });

    await screen.rerender(
      <Harness
        enabled
        environmentId={environmentId}
        connected
        providers={[makeAtum({ status: "warning", models: [] })]}
      />,
    );
    expect(state.calls).toHaveLength(1);
  });

  it("does not fire refreshProviders when enabled providers are already ready and populated", async () => {
    using _fixture = withReadinessFixture(true);
    const environmentId = EnvironmentId.make("env-ready");
    const ready = [
      makeAtum({
        models: [
          {
            slug: "atum-managed:nguyet-thuc",
            name: "GPT-6 Luna",
            isCustom: false,
            capabilities: {},
          },
        ],
      }),
    ];

    await using _screen = await render(
      <Harness enabled environmentId={environmentId} connected providers={ready} />,
      { router: false },
    );

    expect(state.calls).toEqual([]);
  });

  it("does not fire refreshProviders when disabled or lacking permission", async () => {
    using _fixture = withReadinessFixture(false);
    const environmentId = EnvironmentId.make("env-denied");

    await using _screen = await render(
      <Harness enabled environmentId={environmentId} connected providers={[makeAtum()]} />,
      { router: false },
    );

    expect(state.calls).toEqual([]);
  });
});
