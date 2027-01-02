import { RegistryContext } from "@effect/atom-react";
import {
  type AuthEnvironmentScopes,
  type AuthSessionState,
  EnvironmentId,
  ProviderDriverKind,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { serverEnvironment } from "../state/server";
import { environmentSession } from "../state/session";
import {
  ATUM_MANAGED_INSTANCE_ID,
  resetColdOpenProviderRefreshDeduperForTests,
  useWorkColdOpenProviderRefresh,
} from "./workProviderReadiness";

const environmentId = EnvironmentId.make("env-work");
const refresh = serverEnvironment.refreshProviders;

function Harness({ providers }: { providers: ServerProvider[] }) {
  useWorkColdOpenProviderRefresh({ enabled: true, environmentId, connected: true, providers });
  return null;
}

function withSession(scopes: AuthEnvironmentScopes | null) {
  const session = environmentSession.sessionStateAtom(environmentId);
  const value =
    scopes === null
      ? AsyncResult.initial<AuthSessionState>()
      : AsyncResult.success<AuthSessionState>({
          authenticated: true,
          auth: {
            policy: "remote-reachable",
            bootstrapMethods: ["one-time-token"],
            sessionMethods: ["bearer-access-token"],
            sessionCookieName: "t3_session",
          },
          scopes,
        });
  const registry = AtomRegistry.make({ initialValues: [Atom.initialValue(session, value)] });
  registry.mount(session);
  return {
    view: (providers = [makeAtum()]) => (
      <RegistryContext.Provider value={registry}>
        <Harness providers={providers} />
      </RegistryContext.Provider>
    ),
    [Symbol.dispose]() {
      registry.dispose();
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
  it("refreshes an unpopulated managed provider only once across rerenders", async () => {
    using session = withSession(["orchestration:read", "orchestration:operate"]);
    using run = vi.spyOn(refresh, "run").mockReturnValue(Effect.succeed({ providers: [] }));
    await using screen = await render(session.view(), { router: false });

    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(run.mock.calls[0]?.[1]).toEqual({
      environmentId,
      input: { instanceId: ATUM_MANAGED_INSTANCE_ID },
    });
    await screen.rerender(session.view([makeAtum({ status: "warning" })]));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("leaves a ready, populated provider alone", async () => {
    using session = withSession(["orchestration:read", "orchestration:operate"]);
    using run = vi.spyOn(refresh, "run").mockReturnValue(Effect.succeed({ providers: [] }));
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

    await using _screen = await render(session.view(ready), { router: false });
    expect(run).not.toHaveBeenCalled();
  });

  it("probes only after both refresh and operate permissions are available", async () => {
    using pending = withSession(null);
    using reader = withSession(["orchestration:read"]);
    using noRead = withSession(["orchestration:operate"]);
    using operator = withSession(["orchestration:read", "orchestration:operate"]);
    using run = vi.spyOn(refresh, "run").mockReturnValue(Effect.succeed({ providers: [] }));
    await using screen = await render(pending.view(), { router: false });
    await screen.rerender(reader.view());
    await screen.rerender(noRead.view());
    expect(run).not.toHaveBeenCalled();

    await screen.rerender(operator.view());
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  });
});
