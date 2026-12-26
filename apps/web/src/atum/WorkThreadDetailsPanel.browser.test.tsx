// oxlint-disable t3code/no-mock-soup-in-tests -- Existing browser test stubs atoms to verify Work thread details panel layout.
import "~/index.css";
import { useSyncExternalStore } from "react";
import {
  EnvironmentId,
  NodeId,
  ProviderInstanceId,
  ThreadId,
  type ScopedThreadRef,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  version: 0,
  listeners: new Set<() => void>(),
  projection: null as unknown,
  relatedShells: [] as unknown[],
  providers: new Map<EnvironmentId, ReadonlyArray<ServerProvider>>(),
}));

function subscribeState(listener: () => void) {
  state.listeners.add(listener);
  return () => {
    state.listeners.delete(listener);
  };
}

vi.mock(import("../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: null,
    error: null,
    isSuccess: false,
    isPending: false,
  })) as never,
}));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => false) as never,
}));

vi.mock(import("../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useReopenedRemoteTasks: () => new Set(),
  useQuietThreadShell: (() => null) as never,
  useQuietThreadProjection: ((ref: unknown) => {
    useSyncExternalStore(subscribeState, () => state.version);
    return ref === null ? null : { projection: state.projection };
  }) as never,
  useThreadRelationshipShells: (() => {
    useSyncExternalStore(subscribeState, () => state.version);
    return state.projection === null
      ? []
      : [(state.projection as { thread: unknown }).thread, ...state.relatedShells];
  }) as never,
  useProjects: (() => []) as never,
  useHiddenThreadKeys: (() => new Set()) as never,
  useAnyEnvironmentHiding: (() => false) as never,
}));

vi.mock(import("../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironments: (() => []) as never,
  usePrimaryEnvironment: (() => null) as never,
  usePrimaryEnvironmentId: (() => null) as never,
  useEnvironment: (() => null) as never,
  useEnvironmentProviders: (() => state.providers) as never,
  useEnvironmentProvidersIgnoringCheckedAt: (() => state.providers) as never,
}));

vi.mock(import("../state/peerLinks"), () => ({
  peerLinkEnvironment: { readThread: {} } as never,
  useLinkedEnvironments: (() => new Map()) as never,
}));

vi.mock(import("../lib/archivedThreadsState"), () => ({
  useArchivedThreadSnapshots: (() => ({ snapshots: [] })) as never,
}));

vi.mock(import("../remoteOpen"), async (original) => ({
  ...(await original()),
  useRemoteOpenState: () => ({ mode: "local-exec" }) as never,
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }) as never,
}));

vi.mock(import("../state/use-atom-command"), () => ({
  useAtomCommand: (() => async () => AsyncResult.failure(Cause.fail(new Error("unused")))) as never,
}));

import { render } from "../../test/render";
import { ChatCanvasContext } from "../components/chat/ChatCanvasContext";
import { resolveChatCanvasLayout } from "../components/chat/chatCanvasLayout";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { RESET_THREAD_DETAILS_ITEMS } from "../components/chat/threadDetailsItems";
import { WORK_THREAD_DETAILS_ITEMS } from "./workThreadDetails";
import { PopoverCreateHandle } from "../components/ui/popover";
import { updateClientSettings } from "../hooks/useSettings";
import { useRightPanelStore } from "../rightPanelStore";
import { makeThreadProjectionFixture } from "../test-fixtures";
import { WorkThreadDetailsPanel } from "./WorkThreadDetailsPanel";

const environmentId = EnvironmentId.make("environment");
const container = { width: 1200, height: 800 };
const placement = { x: 908, y: 0, right: 12, width: 280, height: 400 } as const;

const codexProviderId = ProviderInstanceId.make("codex");
const claudeProviderId = ProviderInstanceId.make("claude");

const testProviders: ReadonlyArray<ServerProvider> = [
  {
    instanceId: codexProviderId,
    driver: "codex",
    displayName: "Codex",
    models: [
      {
        slug: "gpt-5.4",
        name: "GPT-5.4",
        shortName: "GPT-5.4",
        isCustom: false,
      },
    ],
  } as unknown as ServerProvider,
  {
    instanceId: claudeProviderId,
    driver: "claudeAgent",
    displayName: "Claude",
    models: [
      {
        slug: "claude-opus-4-7",
        name: "Claude Opus 4.7",
        shortName: "Opus 4.7",
        isCustom: false,
      },
    ],
  } as unknown as ServerProvider,
];

function setup(options: { withRunningSubagent?: boolean; canDetach?: boolean } = {}) {
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  updateClientSettings(RESET_THREAD_DETAILS_ITEMS);
  const projection = makeThreadProjectionFixture();
  const childId = ThreadId.make("helper-child");
  state.providers = new Map([[environmentId, testProviders]]);
  state.relatedShells = options.withRunningSubagent
    ? [
        {
          ...projection.thread,
          id: childId,
          title: "Research helper",
          providerInstanceId: claudeProviderId,
          modelSelection: { instanceId: claudeProviderId, model: "claude-opus-4-7" },
          lineage: {
            rootThreadId: projection.thread.id,
            parentThreadId: projection.thread.id,
            relationshipToParent: "subagent",
          },
          activityRunStatus: "running",
          status: "running",
        },
      ]
    : [];
  state.projection = {
    ...projection,
    providerSessions: options.canDetach ? [{ id: "session", status: "ready" }] : [],
    subagents: options.withRunningSubagent
      ? [
          {
            id: NodeId.make("agent-1"),
            threadId: projection.thread.id,
            runId: null,
            parentNodeId: NodeId.make("parent"),
            origin: "app_owned",
            createdBy: "agent",
            driver: "claudeAgent",
            providerInstanceId: claudeProviderId,
            providerThreadId: null,
            childThreadId: childId,
            nativeTaskRef: null,
            prompt: "Research options",
            title: "Research helper",
            model: "claude-opus-4-7",
            modelSelection: { instanceId: claudeProviderId, model: "claude-opus-4-7" },
            status: "running",
            result: null,
            startedAt: projection.thread.updatedAt,
            completedAt: null,
            updatedAt: projection.thread.updatedAt,
          },
        ]
      : [],
  };

  const anchor = document.createElement("div");
  document.body.append(anchor);
  const measureDetailsCard = vi.fn();
  const threadRef: ScopedThreadRef = { environmentId, threadId: projection.thread.id };

  return {
    anchor: { current: anchor },
    handle: PopoverCreateHandle(),
    measureDetailsCard,
    threadRef,
    projection,
    childId,
    [Symbol.dispose]: () => anchor.remove(),
  };
}

function Panel({
  fixture,
  inline = true,
  openInCwd = null,
}: {
  fixture: ReturnType<typeof setup>;
  inline?: boolean;
  openInCwd?: string | null;
}) {
  return (
    <ChatCanvasContext
      value={{
        container,
        lane: { padding: 48, minChatWidth: 640 },
        layout: resolveChatCanvasLayout({ container, preview: null }),
        previewKey: null,
        measureDetailsCard: fixture.measureDetailsCard,
        detailsCardTopInset: 0,
        preferredDetailsCard: placement,
        detailsCardPlacement: inline ? placement : null,
      }}
    >
      <WorkThreadDetailsPanel
        anchor={fixture.anchor}
        handle={fixture.handle}
        environmentId={fixture.threadRef.environmentId}
        threadId={fixture.threadRef.threadId}
        usage={{
          providerInstanceId: codexProviderId,
          model: "gpt-5.4",
          sources: [],
          contextWindow: null,
        }}
        keybindings={DEFAULT_RESOLVED_KEYBINDINGS}
        availableEditors={["file-manager"]}
        showOpenInPicker={openInCwd !== null}
        openInShortcutEnabled={false}
        openInCwd={openInCwd}
      />
    </ChatCanvasContext>
  );
}

it("shows Models & helpers with Lead and helper model labels, and omits Code/git controls", async () => {
  using fixture = setup({ withRunningSubagent: true, canDetach: true });
  await using _screen = await render(<Panel fixture={fixture} />);

  await expect.element(page.getByText("Models & helpers · 1 working")).toBeVisible();
  await expect.element(page.getByText("GPT-5.4", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Lead", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Research helper", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Opus 4.7", { exact: true })).toBeVisible();

  expect(document.getElementById("thread-details-workspace-heading")).toBeNull();
  expect(document.getElementById("thread-details-version-control-heading")).toBeNull();
  await expect.element(page.getByText("Open in")).not.toBeInTheDocument();
  // The refill control stays mounted, hidden while any section has content.
  await expect.element(page.getByText("Choose what to show")).not.toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "More thread actions" }))
    .not.toBeInTheDocument();
});

it("stays on screen for a single-model chat, naming its Lead model", async () => {
  using fixture = setup({ withRunningSubagent: false });
  await using _screen = await render(<Panel fixture={fixture} />);

  const inlineAside = () =>
    document.querySelector<HTMLElement>('[data-thread-details-panel="inline"]');
  await expect.element(page.getByText("Models & helpers", { exact: true })).toBeVisible();
  await expect.element(page.getByText("GPT-5.4", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Lead", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Earlier helpers")).not.toBeInTheDocument();
  await expect.element(inlineAside()).toBeVisible();
  await vi.waitFor(() => {
    expect(inlineAside()?.getAttribute("data-empty")).toBeNull();
    const lastCall = fixture.measureDetailsCard.mock.lastCall?.[0] as
      | { fullContentHeight: number }
      | undefined;
    expect(lastCall?.fullContentHeight).toBeGreaterThan(0);
  });
});

it("shows the thread folder's Open in control without Code's workspace or Git sections", async () => {
  using fixture = setup({ withRunningSubagent: false });
  await using _screen = await render(<Panel fixture={fixture} openInCwd="/scratch/folder-1" />);

  await expect.element(page.getByRole("button", { name: /^Open in/ }).first()).toBeVisible();
  expect(document.getElementById("work-thread-details-workspace-heading")).not.toBeNull();
  expect(document.getElementById("thread-details-version-control-heading")).toBeNull();
  await expect.element(page.getByText("Project scripts")).not.toBeInTheDocument();
});

it("offers Choose what to show once every section is hidden", async () => {
  using fixture = setup({ withRunningSubagent: false });
  updateClientSettings({
    threadDetailsItems: Object.fromEntries(
      WORK_THREAD_DETAILS_ITEMS.map((item) => [item.id, false]),
    ),
  });
  await using _screen = await render(<Panel fixture={fixture} />);

  const choose = page.getByRole("button", { name: "Choose what to show" });
  await expect.element(choose).toBeVisible();
  await expect.element(page.getByText("Lead", { exact: true })).not.toBeInTheDocument();
  await userEvent.click(choose);
  await expect
    .element(page.getByRole("menuitemcheckbox", { name: "Models & helpers" }))
    .toBeVisible();
});

it("right-click context menu offers every Work section and no Code-only item", async () => {
  using fixture = setup({ withRunningSubagent: true });
  await using _screen = await render(<Panel fixture={fixture} />);

  const heading = page.getByText("Models & helpers · 1 working");
  await expect.element(heading).toBeVisible();
  await userEvent.click(heading, { button: "right" });

  for (const name of [
    "Open in editor",
    "Automations",
    "Models & helpers",
    "Side chats",
    "Usage limits",
    "Context window",
  ]) {
    await expect.element(page.getByRole("menuitemcheckbox", { name })).toBeVisible();
  }
  expect(
    [...document.querySelectorAll('[role="menuitemcheckbox"]')].map((item) => item.textContent),
  ).toHaveLength(6);
});
