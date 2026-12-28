/* oxlint-disable t3code/no-dom-test-environment, t3code/no-mock-soup-in-tests -- the wrappers need effects and native host modules; the config's React test list is an upstream file this overlay never edits */
// @vitest-environment jsdom
// The Work root and the empty detail column while no Mac is connected
// (REQ-MOBILE-WORK-AUTO-CONNECT-UX-01), driven by the real peer engine over a fake native bridge.
import { act, type ComponentType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const seen = vi.hoisted(() => ({
  homeProps: null as unknown,
  detailProps: null as unknown,
  connection: {
    hasConnections: false,
    hasReadyEnvironment: false,
    isLoadingConnections: false,
    networkStatus: "online",
  },
  tabs: { bottomClearance: 83 } as { bottomClearance: number } | null,
}));

vi.mock("react-native", async () => {
  const { createElement } = await import("react");
  type Props = Record<string, unknown> & { children?: ReactNode };
  const box = (kind: string) => (props: Props) =>
    createElement(
      "div",
      {
        "data-kind": kind,
        "data-style": JSON.stringify(props.contentContainerStyle ?? props.style ?? null),
      },
      props.children,
    );
  return {
    Platform: { OS: "ios" },
    View: box("view"),
    ScrollView: box("scroll"),
    ActivityIndicator: box("spinner"),
    Pressable: (props: Props) =>
      createElement(
        "button",
        {
          "aria-label": props.accessibilityLabel as string,
          disabled: props.disabled as boolean,
          onClick: props.onPress as () => void,
        },
        props.children,
      ),
  };
});
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ setOptions: vi.fn() }),
  useRoute: () => ({ name: "SettingsEnvironmentNew" }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 163, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { children?: ReactNode }) => <span>{props.children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: (props: { children?: ReactNode }) => props.children,
}));
vi.mock("../../native/native-layout-metrics", () => ({
  useNativeColumnLayoutMetrics: () => null,
}));
vi.mock("../../native/v5-workspace-context", async () => {
  const { createContext } = await import("react");
  return { NativePrimaryColumnContext: createContext(null) };
});
vi.mock("../../features/layout/workspace/WorkspaceTabsContext", () => ({
  useWorkspaceTabControls: () => seen.tabs,
}));
vi.mock("./workspaceListInsets", () => ({ useWorkspaceListEmptyTopInset: () => 163 }));
vi.mock("../../state/workspace", () => ({ useWorkspaceConnectionState: () => seen.connection }));
vi.mock("../../features/home/HomeScreen", () => ({
  HomeScreen: (props: unknown) => {
    seen.homeProps = props;
    return <main>No environments connected, Add environment</main>;
  },
}));
vi.mock("../../features/layout/WorkspaceEmptyDetail", () => ({
  WorkspaceEmptyDetail: (props: unknown) => {
    seen.detailProps = props;
    return <main>No environments connected, Add environment</main>;
  },
}));

import { ATUM_MOBILE_GRAFT_EN_COPY as copy } from "../copy";
import { type AtumGraftRuntime, setAtumGraftRuntime } from "../graftRuntime";
import type { AtumHostBridge } from "../hostBridge";
import { type AtumOnboardingAdapter, createAtumPeerEnvironmentsEngine } from "../peerEnvironments";
import { createPeerPresentationStore } from "../peerPresentation";
import type { AtumMobilePeer, AtumMobilePeersSnapshot } from "../peers.logic";
import { AtumMacsRouteScreen } from "../routes/AtumMacsRoute";
import { HomeScreen } from "./AtumHomeScreen";
import { WorkspaceEmptyDetail } from "./AtumWorkspaceEmptyDetail";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const mac = (overrides: Partial<AtumMobilePeer> = {}): AtumMobilePeer => ({
  deviceServiceId: "dev-1",
  displayName: "Studio Mac",
  livenessState: "online",
  reachable: true,
  status: "ready",
  reconnectRequired: false,
  environmentId: "env-1",
  httpBaseUrl: "https://mac1.relay.atumplatform.com",
  wsBaseUrl: "wss://mac1.relay.atumplatform.com",
  enrollmentEpoch: 1,
  routeEpoch: 1,
  routeExpiresAtMs: 5_000_000,
  ...overrides,
});
const snapshotOf = (peers: AtumMobilePeer[], seq = 1): AtumMobilePeersSnapshot => ({
  contract: "atum.work.peers/1",
  generation: 1,
  seq,
  revision: String(seq),
  observedAtMs: 1,
  peers,
});

function deferred<A>() {
  let resolve!: (value: A) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<A>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

/** The live session's shape (`graftSession.ts`) with native's replies held by the test. */
function createSession() {
  const peers = deferred<AtumMobilePeersSnapshot>();
  const credentials: Array<ReturnType<typeof deferred<{ ok: false; code: "budget_exhausted" }>>> =
    [];
  const issueCredential = vi.fn(() => {
    const reply = deferred<{ ok: false; code: "budget_exhausted" }>();
    credentials.push(reply);
    return reply.promise;
  });
  const bridge = {
    getGeneration: () => 1,
    getPeers: () => peers.promise,
    subscribePeers: () => () => undefined,
    onAccountTeardown: () => () => undefined,
    issueCredential,
  } as unknown as AtumHostBridge;
  const engine = createAtumPeerEnvironmentsEngine({
    bridge,
    onboarding: {
      listSavedEnvironments: async () => [],
    } as unknown as AtumOnboardingAdapter,
    signer: { createProof: async () => "proof" },
    presentationStore: createPeerPresentationStore(),
    now: () => 1_000,
  });
  const runtime: AtumGraftRuntime = {
    bridge,
    engine,
    refresh: async () => void (await engine.refreshFromHost({ forceRefresh: true })),
    reconnect: async (deviceServiceId) => void (await engine.reconnectPeer(deviceServiceId)),
    retry: async () => undefined,
  };
  return { engine, runtime, peers, credentials, issueCredential };
}

const Home = HomeScreen as unknown as ComponentType<{
  catalogState: unknown;
  marker: string;
  threads: { archivedAt: string | null }[];
  pendingTasks: unknown[];
}>;
const surfaces: ReadonlyArray<readonly [string, () => ReactNode]> = [
  [
    "HomeScreen",
    () => <Home catalogState={seen.connection} marker="home" threads={[]} pendingTasks={[]} />,
  ],
  [
    "WorkspaceEmptyDetail",
    () => <WorkspaceEmptyDetail onAddConnection={() => undefined} onStartNewTask={() => {}} />,
  ],
];

let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
let session: ReturnType<typeof createSession>;

const flush = (work: () => void = () => undefined) =>
  act(async () => {
    work();
    // Every reply here is a promise the test already settled, so the chain is only microtasks.
    for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
  });
const text = () => container.textContent ?? "";
const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const spinners = () => container.querySelectorAll('[data-kind="spinner"]').length;

beforeEach(() => {
  seen.homeProps = null;
  seen.detailProps = null;
  seen.connection = {
    hasConnections: false,
    hasReadyEnvironment: false,
    isLoadingConnections: false,
    networkStatus: "online",
  };
  seen.tabs = { bottomClearance: 83 };
  container = document.createElement("div");
  root = createRoot(container);
  session = createSession();
});
afterEach(async () => {
  if (!seen.connection.hasReadyEnvironment) expect(text()).not.toMatch(/environment/i);
  await flush(() => {
    root.unmount();
    session.engine.stop();
    setAtumGraftRuntime(null);
  });
});

describe.each(surfaces)("%s with no Mac connected", (_name, surface) => {
  it("waits calmly from launch through the first pairing, then shows the outcome", async () => {
    await flush(() => root.render(surface()));
    expect(text()).toBe(copy.loading);
    expect(spinners()).toBe(1);

    await flush(() => {
      setAtumGraftRuntime(session.runtime);
      void session.engine.start();
    });
    expect(text()).toBe(copy.loading);

    await flush(() => session.peers.resolve(snapshotOf([mac()])));
    expect(session.issueCredential).toHaveBeenCalledOnce();
    expect(session.engine.isBootstrapping()).toBe(true);
    expect(text()).toBe(copy.reconnecting);

    await flush(() => session.credentials[0]!.resolve({ ok: false, code: "budget_exhausted" }));
    expect(text()).toContain(copy.yourMacs);
    expect(text()).toContain(copy.signedOutTitle("Studio Mac"));
    expect(button(copy.reconnect)).not.toBeNull();
    expect(spinners()).toBe(0);

    // Only the per-Mac state changes, with the same runtime, snapshot and loading flags.
    await act(async () => {
      await session.engine.handleConnectionFailure("env-1", {
        errorTag: "ConnectionBlockedError",
        failureCause: "clock_skew",
      });
    });
    expect(text()).toContain(copy.clockSkewTitle);
    expect(button(copy.reconnect)).toBeNull();
  });

  it("reconnects one Mac in place: its button spins until native settles, the others stay live", async () => {
    // The catalog retains disabled entries when the native host requires Reconnect.
    seen.connection = { ...seen.connection, hasConnections: true };
    await flush(() => {
      setAtumGraftRuntime(session.runtime);
      root.render(surface());
      void session.engine.start();
      session.peers.resolve(
        snapshotOf([
          mac({ reconnectRequired: true }),
          mac({ deviceServiceId: "dev-2", environmentId: "env-2", reconnectRequired: true }),
        ]),
      );
    });
    expect(session.issueCredential).not.toHaveBeenCalled();
    const reconnects = () =>
      [...container.querySelectorAll("button")].filter(
        (entry) => entry.getAttribute("aria-label") === copy.reconnect,
      );
    expect(reconnects().map((entry) => entry.disabled)).toEqual([false, false]);

    await flush(() => reconnects()[0]!.click());
    expect(session.issueCredential).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ deviceServiceId: "dev-1", reason: "user_reconnect" }),
    );
    expect(reconnects().map((entry) => entry.disabled)).toEqual([true, false]);
    expect(spinners()).toBe(1);

    await flush(() => session.credentials[0]!.resolve({ ok: false, code: "budget_exhausted" }));
    expect(reconnects().map((entry) => entry.disabled)).toEqual([false, false]);
    expect(spinners()).toBe(0);

    await flush(() => reconnects()[0]!.click());
    await flush(() => session.credentials[1]!.reject(new Error("unavailable")));
    expect(reconnects()[0]!.disabled).toBe(false);
    expect(spinners()).toBe(0);
  });

  it("distinguishes an empty account from a failed read and recovers on Refresh", async () => {
    await flush(() => {
      setAtumGraftRuntime(session.runtime);
      root.render(surface());
      void session.engine.start();
      session.peers.resolve(snapshotOf([]));
    });
    expect(text()).toBe(`${copy.noMacTitle}${copy.noMacBody}${copy.refresh}`);
    expect(button(copy.refresh)!.disabled).toBe(false);

    const failing = createSession();
    await flush(() => {
      setAtumGraftRuntime(failing.runtime);
      void failing.engine.start().catch(() => undefined);
    });
    expect(text()).toBe(copy.loading);
    await flush(() => failing.peers.reject(new Error("unavailable")));
    expect(text()).toBe(`${copy.genericTitle}${copy.genericBody}${copy.refresh}`);
    const next = deferred<AtumMobilePeersSnapshot>();
    const read = vi.spyOn(failing.runtime.bridge, "getPeers").mockReturnValueOnce(next.promise);
    await flush(() => button(copy.refresh)!.click());
    expect(read).toHaveBeenCalledWith({ forceRefresh: true });
    expect(button(copy.refresh)!.disabled).toBe(true);
    await flush(() => next.resolve(snapshotOf([mac({ reconnectRequired: true })])));
    expect(text()).toContain(copy.yourMacs);
    expect(button(copy.reconnect)!.disabled).toBe(false);
    expect(button(copy.refresh)!.disabled).toBe(false);
    await flush(() => failing.engine.stop());
  });

  it("says the phone is offline, and keeps waiting while T3 reads its saved connections", async () => {
    seen.connection = { ...seen.connection, networkStatus: "offline" };
    await flush(() => {
      setAtumGraftRuntime(session.runtime);
      root.render(surface());
      void session.engine.start();
      session.peers.resolve(snapshotOf([]));
    });
    expect(text()).toContain(copy.phoneOfflineTitle);
    expect(button(copy.tryAgain)).not.toBeNull();

    seen.connection = { ...seen.connection, isLoadingConnections: true };
    await flush(() => root.render(surface()));
    expect(text()).toBe(copy.loading);
  });
});

describe("what stays T3's", () => {
  it("passes a connected home and detail through with the same props", async () => {
    seen.connection = { ...seen.connection, hasConnections: true, hasReadyEnvironment: true };
    await flush(() => root.render(surfaces[0]![1]()));
    expect(seen.homeProps).toEqual({
      catalogState: seen.connection,
      marker: "home",
      threads: [],
      pendingTasks: [],
    });
    const onStartNewTask = () => undefined;
    await flush(() =>
      root.render(<WorkspaceEmptyDetail tab="threads" onStartNewTask={onStartNewTask} />),
    );
    expect(seen.detailProps).toEqual({ tab: "threads", onStartNewTask });
  });

  it("keeps T3's hint beside Settings, pull requests and issues", async () => {
    for (const tab of ["settings", "pullRequests", "issues"] as const) {
      seen.detailProps = null;
      await flush(() => root.render(<WorkspaceEmptyDetail tab={tab} />));
      expect(seen.detailProps).toEqual({ tab });
    }
    await flush(() => root.render(null));
  });

  it("keeps cached threads and pending tasks available offline", async () => {
    seen.connection = { ...seen.connection, hasConnections: true, networkStatus: "offline" };
    for (const rows of [
      { threads: [{ archivedAt: null }], pendingTasks: [] },
      { threads: [], pendingTasks: [{}] },
    ]) {
      seen.homeProps = null;
      await flush(() =>
        root.render(<Home catalogState={seen.connection} marker="home" {...rows} />),
      );
      expect(seen.homeProps).toMatchObject(rows);
    }
    await flush(() => root.render(null));
  });

  it.each(surfaces)("%s clears the host's header and the tab bar", async (_name, surface) => {
    await flush(() => {
      setAtumGraftRuntime(session.runtime);
      root.render(surface());
      void session.engine.start();
      session.peers.resolve(snapshotOf([mac({ reconnectRequired: true })]));
    });
    const scroll = container.querySelector('[data-kind="scroll"]')!;
    expect(JSON.parse(scroll.getAttribute("data-style")!)).toMatchObject({
      paddingTop: 163 + 16,
      paddingBottom: 83 + 16,
    });
    seen.tabs = null;
    await flush(() => root.render(surface()));
    expect(text()).toContain(copy.yourMacs);
  });
});

it("updates the standalone Macs route after pairing fails without a new snapshot", async () => {
  await flush(() => {
    setAtumGraftRuntime(session.runtime);
    root.render(<AtumMacsRouteScreen />);
    void session.engine.start();
    session.peers.resolve(snapshotOf([mac()]));
  });
  expect(text()).toBe(copy.reconnecting);
  await flush(() => session.credentials[0]!.resolve({ ok: false, code: "budget_exhausted" }));
  expect(button(copy.reconnect)!.disabled).toBe(false);
  vi.spyOn(session.runtime, "reconnect")
    .mockImplementationOnce(() => {
      throw new Error("unavailable");
    })
    .mockResolvedValueOnce(undefined);
  await flush(() => button(copy.reconnect)!.click());
  expect(button(copy.reconnect)!.disabled).toBe(false);
  await flush(() => button(copy.reconnect)!.click());
  expect(button(copy.reconnect)!.disabled).toBe(false);
  expect(spinners()).toBe(0);
});
