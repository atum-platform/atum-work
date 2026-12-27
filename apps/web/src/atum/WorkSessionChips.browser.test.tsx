import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  ORCHESTRATION_V2_WS_METHODS,
  RunId,
  ThreadId,
  WS_METHODS,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { officeStarters } from "@t3tools/shared/workOfficeStarters";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import type { WorkLearningSubmission } from "~/components/chat/workSubmitAccess";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { setAppearanceMode } from "~/hooks/useTheme";
import stylesheet from "~/index.css?inline";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  dispatchedCommands,
  emitThreadEvent,
  installFakeEnvironment,
  isThreadSubscribed,
  publishFakeThread,
  runningRun,
  threadWithHistory,
  userItem,
  type FakeDriver,
} from "../../test/fakeEnvironment.atum";
import { render } from "../../test/render";
import { WorkSessionChips } from "./WorkSessionChips";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment.atum"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/atum/surfaceMode"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    // A Work build starts every chat in Work; the file panel reads it from here.
    useActiveAtumSurfaceMode: () => "work" as const,
    useAtumSurfaceModeController: (...args) => ({
      ...actual.useAtumSurfaceModeController(...args),
      mode: "work" as const,
    }),
  };
});

it("opens separate starters from the Slides and Design chips", async () => {
  const onChoose = vi.fn(async () => {});
  await using _chips = await render(<WorkSessionChips disabled={false} onChoose={onChoose} />, {
    router: false,
  });
  await page.getByRole("button", { name: "Slides", exact: true }).click();
  expect(onChoose).toHaveBeenLastCalledWith("pptx");
  await page.getByRole("button", { name: "Design", exact: true }).click();
  expect(onChoose).toHaveBeenLastCalledWith("svg");
});

it.each(["light", "dark"] as const)(
  "opens a Work starter and preserves the draft (%s)",
  async (theme) => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1440, 900);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    const style = document.createElement("style");
    style.textContent = stylesheet;
    const previousMode = document.documentElement.dataset.atumMode;
    document.documentElement.dataset.atumMode = "work";
    document.head.append(style);
    using _style = {
      [Symbol.dispose]: () => {
        if (previousMode === undefined) delete document.documentElement.dataset.atumMode;
        else document.documentElement.dataset.atumMode = previousMode;
        style.remove();
        setAppearanceMode("system");
      },
    };
    setAppearanceMode(theme);

    const assetPath = "/api/assets/work-starter/Untitled.docx";
    const documentBytes = Uint8Array.from(atob(officeStarters.docx), (char) => char.charCodeAt(0));
    using _environment = installFakeEnvironment([], {
      workStarters: true,
      assets: new Map([[assetPath, new Blob([documentBytes])]]),
    });
    using _asset = answerRpc(WS_METHODS.assetsCreateUrl, () =>
      Effect.succeed({ relativeUrl: assetPath, expiresAt: Number.MAX_SAFE_INTEGER }),
    );
    using _file = answerRpc(WS_METHODS.projectsReadFile, () =>
      Effect.succeed({
        relativePath: "Untitled.docx",
        contents: "",
        byteLength: documentBytes.byteLength,
        truncated: false,
      }),
    );
    using _entries = answerRpc(WS_METHODS.projectsListEntries, () =>
      Effect.succeed({ entries: [{ path: "Untitled.docx", kind: "file" }], truncated: false }),
    );
    const launches: OrchestrationV2ThreadLaunchInput[] = [];
    using _launch = answerRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      (input: OrchestrationV2ThreadLaunchInput) => {
        const id = input.threadId;
        if (id === undefined) throw new Error("Work must promote the existing draft ID.");
        launches.push(input);
        return publishFakeThread({
          id,
          title: input.title,
          modelSelection: input.modelSelection,
          worktreePath: "/workspace/render/work-starter",
          runs: [],
          items: [],
        }).pipe(
          Effect.map((projection) => ({
            threadId: id,
            projection,
            resumed: false,
            workStarter: { format: "docx", relativePath: "Untitled.docx" },
          })),
        );
      },
    );
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const draftId = DraftId.make(`draft-work-starter-${theme}`);
    const threadId = ThreadId.make(`thread-work-starter-${theme}`);
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });
    const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });

    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    for (const label of ["Write", "Design", "Analyze numbers", "Slides"]) {
      await expect.element(page.getByRole("button", { name: label, exact: true })).toBeEnabled();
    }
    const write = page.getByRole("button", { name: "Write", exact: true });
    expect(write.element().getBoundingClientRect().top).toBeGreaterThan(
      editor.element().getBoundingClientRect().bottom,
    );
    const evidence = import.meta.env.VITE_COWORK_EVIDENCE;
    if (evidence) await page.screenshot({ path: `${evidence}/new-session-${theme}.png` });
    useComposerDraftStore.getState().setPrompt(draftId, "Draft a weekly update");
    await expect.element(editor).toHaveTextContent("Draft a weekly update");
    // The chips are the only starter: no Create menu beside them (owner 2026-11-29).
    await expect
      .element(page.getByRole("button", { name: "Create", exact: true }))
      .not.toBeInTheDocument();
    await write.click();
    await expect.element(page.getByText("Untitled.docx", { exact: true }).first()).toBeVisible();
    await expect.element(page.getByText(/Fit to width/)).toBeVisible();
    // Doc mode: one header names the file, and the file list stays closed (owner 2026-11-29).
    expect(document.querySelectorAll("[data-surface-subheader]")).toHaveLength(1);
    await expect
      .element(page.getByRole("complementary", { name: "File explorer" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText("Loading files...", { exact: true }))
      .not.toBeInTheDocument();
    await expect.element(editor).toHaveTextContent("Draft a weekly update");
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({
      threadId,
      workFormat: "docx",
      workspaceStrategy: { type: "root" },
    });
    expect(launches[0]?.initialMessage).toBeUndefined();
    if (evidence) await page.screenshot({ path: `${evidence}/document-${theme}.png` });
  },
);

it("launches a Work composer draft locally without calling submitLearning", async () => {
  using _environment = installFakeEnvironment([], { workStarters: true });
  const draftId = DraftId.make("work-composer-local");
  const threadId = ThreadId.make("draft-local");
  const launches: OrchestrationV2ThreadLaunchInput[] = [];
  using _launch = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: OrchestrationV2ThreadLaunchInput) => {
      launches.push(input);
      return publishFakeThread({
        id: threadId,
        title: input.title,
        modelSelection: input.modelSelection,
        runs: [],
        items: [],
      }).pipe(Effect.map((projection) => ({ threadId, projection, resumed: false })));
    },
  );
  const submitLearning = vi.fn(async (_input: WorkLearningSubmission) => ({
    status: "started" as const,
    threadId: ThreadId.make("work-learning-receipt"),
  }));
  vi.stubGlobal("atumWork", { readModelAccess: async () => "allowed", submitLearning });
  using _bridge = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draft = useComposerDraftStore.getState();
  draft.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId,
  });
  draft.setPrompt(draftId, "Remember the weekly update format.");
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveTextContent("Remember the weekly update format.");
  const send = page.getByRole("button", { name: "Submit message", exact: true });
  await expect.element(send).toBeEnabled();
  await send.click();

  await vi.waitFor(() => expect(launches).toHaveLength(1));
  expect(launches[0]).toMatchObject({
    threadId,
    initialMessage: { text: "Remember the weekly update format." },
  });
  expect(submitLearning).not.toHaveBeenCalled();
});

it("dispatches follow-ups on existing work-learning threads locally without calling submitLearning", async () => {
  const thread = threadWithHistory("work-learning-existing-session", 2);
  using _environment = installFakeEnvironment([thread], {
    workStarters: true,
    acceptCommands: true,
  });
  const submitLearning = vi.fn(async (_input: WorkLearningSubmission) => ({
    status: "started" as const,
    threadId: thread.id,
  }));
  vi.stubGlobal("atumWork", {
    readModelAccess: async () => "allowed",
    submitLearning,
    supportsLearningAttachments: true,
  });
  using _bridge = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useComposerDraftStore
    .getState()
    .setPrompt(scopeThreadRef(ENVIRONMENT_ID, thread.id), "Continue locally.");
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 1 for ${thread.id}.`)).toBeVisible();
  const send = page.getByRole("button", { name: "Submit message", exact: true });
  await expect.element(send).toBeEnabled();
  await send.click();

  const sends = () => dispatchedCommands().filter((command) => command.type === "message.dispatch");
  await vi.waitFor(() => expect(sends()).toHaveLength(1));
  expect(sends()[0]).toMatchObject({ threadId: thread.id, text: "Continue locally." });
  expect(submitLearning).not.toHaveBeenCalled();
});

it.each(["starting", "running"] as const)(
  "disables follow-ups while a work-learning run is %s and dispatches locally once completed",
  async (status) => {
    const threadId = ThreadId.make(`work-learning-${status}-session`);
    const runId = RunId.make(`work-learning-${status}-run`);
    const activeRun = { ...runningRun(threadId, runId, 1, "work-learning-user-0"), status };
    const thread = {
      id: threadId,
      title: "Active work learning",
      runs: [activeRun],
      items: [userItem(threadId, runId, "work-learning-user-0", 0, "Initial work prompt.")],
    };
    using _environment = installFakeEnvironment([thread], {
      workStarters: true,
      acceptCommands: true,
    });
    const submitLearning = vi.fn(async (_input: WorkLearningSubmission) => ({
      status: "started" as const,
      threadId,
    }));
    vi.stubGlobal("atumWork", {
      readModelAccess: async () => "allowed",
      submitLearning,
      supportsLearningAttachments: true,
    });
    using _bridge = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    useComposerDraftStore
      .getState()
      .setPrompt(scopeThreadRef(ENVIRONMENT_ID, threadId), "Follow up after active run.");
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threadId}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    await expect.element(page.getByText("Initial work prompt.")).toBeVisible();
    await vi.waitFor(() => expect(isThreadSubscribed(threadId)).toBe(true));

    const busySend = page.getByRole("button", { name: "Submitting message", exact: true });
    await expect.element(busySend).toBeDisabled();
    await expect.element(busySend).toHaveAttribute("aria-busy", "true");
    expect(
      page.getByRole("button", { name: "Queue message", exact: true }).elements(),
    ).toHaveLength(0);
    expect(
      page.getByRole("button", { name: "Steer message", exact: true }).elements(),
    ).toHaveLength(0);

    const editor = page.getByTestId("composer-editor");
    await userEvent.click(editor);
    await userEvent.keyboard("{Enter}");
    const sends = () =>
      dispatchedCommands().filter((command) => command.type === "message.dispatch");
    expect(sends()).toHaveLength(0);
    expect(submitLearning).not.toHaveBeenCalled();

    await emitThreadEvent(threadId, {
      type: "run.updated",
      payload: {
        ...activeRun,
        status: "completed",
        completedAt: activeRun.startedAt,
      },
    });

    const send = page.getByRole("button", { name: "Submit message", exact: true });
    await expect.element(send).toBeEnabled();
    await send.click();

    await vi.waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]).toMatchObject({ threadId, text: "Follow up after active run." });
    expect(submitLearning).not.toHaveBeenCalled();
  },
);
