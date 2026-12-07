import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  retainSettingsScope,
  validateSettingsRouteSearch,
} from "../components/settings/settingsScopeNavigation";
import type { AppRouter } from "../router";
import { openHostSettingsPage } from "./hostSettingsNavigation";

vi.mock("../rpc/atomRegistry", () => ({ appAtomRegistry: { get: () => null } }));
vi.mock("../state/primaryEnvironment", () => ({ localEnvironmentIdAtom: {} }));

const LOCAL = EnvironmentId.make("this-mac");

// The real Settings search contract: T3's retain middleware on the layout, the Providers page's own keys.
function createSettingsRouter(initialEntry: string) {
  const root = createRootRoute();
  const settings = createRoute({
    getParentRoute: () => root,
    path: "settings",
    validateSearch: validateSettingsRouteSearch,
    search: { middlewares: [retainSettingsScope] },
  });
  const general = createRoute({ getParentRoute: () => settings, path: "general" });
  const chat = createRoute({ getParentRoute: () => settings, path: "chat" });
  const providers = createRoute({
    getParentRoute: () => settings,
    path: "providers",
    validateSearch: (raw: Record<string, unknown>) => ({
      ...(typeof raw.environmentId === "string" && raw.environmentId.trim()
        ? { environmentId: EnvironmentId.make(raw.environmentId) }
        : {}),
      ...(typeof raw.instanceId === "string" && raw.instanceId.trim()
        ? { instanceId: ProviderInstanceId.make(raw.instanceId) }
        : {}),
    }),
  });
  const thread = createRoute({ getParentRoute: () => root, path: "thread" });
  const router = createRouter({
    routeTree: root.addChildren([settings.addChildren([general, chat, providers]), thread]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  return router;
}

const REMOTE_SCOPE = "/settings/general?machine=remote-box&project=repository%3Aapp";

describe("Atum host settings navigation", () => {
  it("opens Providers on this Mac even after a remote machine and project were picked", async () => {
    const router = createSettingsRouter(REMOTE_SCOPE);
    await router.load();
    expect(router.state.location.search).toMatchObject({ machine: "remote-box" });

    await expect(
      openHostSettingsPage(
        router as unknown as AppRouter,
        "providers",
        { instance: "codex", machine: "local" },
        () => LOCAL,
      ),
    ).resolves.toBe(true);

    expect(router.state.location.pathname).toBe("/settings/providers");
    const search = router.state.location.search as Record<string, unknown>;
    expect(search.environmentId).toBe(LOCAL);
    expect(search.instanceId).toBe("codex");
    expect(search.machine).toBe(LOCAL);
    expect(search.project).toBeUndefined();
    expect(search.checkout).toBeUndefined();
  });

  it("names no stale scope when this Mac is not known yet", async () => {
    const router = createSettingsRouter(REMOTE_SCOPE);
    await router.load();
    await openHostSettingsPage(
      router as unknown as AppRouter,
      "chat",
      { machine: "local" },
      () => null,
    );
    const search = router.state.location.search as Record<string, unknown>;
    expect(router.state.location.pathname).toBe("/settings/chat");
    expect(search.machine).toBeUndefined();
    expect(search.project).toBeUndefined();
  });

  it("U9: a navigation naming only an instance inherits the remote scope, a raw history push does not", async () => {
    // T11, the trap the explicit machine prevents: router.navigate runs T3's retain middleware.
    const navigated = createSettingsRouter(REMOTE_SCOPE);
    await navigated.load();
    await navigated.navigate({
      to: "/settings/providers",
      search: { instanceId: ProviderInstanceId.make("codex") },
    });
    expect(navigated.state.location.search).toMatchObject({
      machine: "remote-box",
      instanceId: "codex",
    });

    // Desktop's legacy route script writes history directly; no search middleware sees that entry.
    const pushed = createSettingsRouter(REMOTE_SCOPE);
    await pushed.load();
    pushed.history.push("/settings/providers?instanceId=codex");
    // Unmounted, the router reads the new entry on load, as the mounted one does on the history event.
    await pushed.load();
    expect(pushed.state.location.pathname).toBe("/settings/providers");
    const search = pushed.state.location.search as Record<string, unknown>;
    expect(search.machine).toBeUndefined();
    expect(search.instanceId).toBe("codex");
  });

  it.each([
    ["an unknown page", "secrets", {}],
    ["a URL as the page", "/settings/providers", {}],
    ["an unknown machine token", "providers", { machine: "remote-box" }],
    ["an instance outside Providers", "general", { instance: "codex" }],
    ["a malformed instance", "providers", { instance: "../../x" }],
  ])("refuses %s and leaves the view where it was", async (_name, page, options) => {
    const router = createSettingsRouter("/thread");
    await router.load();
    await expect(
      openHostSettingsPage(router as unknown as AppRouter, page, options, () => LOCAL),
    ).resolves.toBe(false);
    expect(router.state.location.pathname).toBe("/thread");
  });
});
