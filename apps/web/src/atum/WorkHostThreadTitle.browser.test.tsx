import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import type { GuestShareId, ThreadGuestShare, ThreadId } from "@t3tools/contracts";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import stylesheet from "~/index.css?inline";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { toggleAtumRightPanel } from "./rightPanel";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment.atum";
import { render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment.atum"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// The Atum Work build with the open chat's mode set per test.
const surface = vi.hoisted(() => ({ mode: "work" as "work" | "code" }));
vi.mock(import("~/atum/surfaceMode"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    isAtumWorkBuild: true,
    useActiveAtumSurfaceMode: () => surface.mode,
    useAtumSurfaceModeController: (...args) => ({
      ...actual.useAtumSurfaceModeController(...args),
      mode: surface.mode,
    }),
  };
});

const HEADER = "[data-chat-header]";
const SUMMARY_TOGGLE = { name: "Toggle thread details panel" } as const;
const breadcrumb = () => page.getByRole("navigation", { name: "Thread breadcrumb" });
const summaryOpen = () =>
  document.querySelector(
    '[data-thread-details-panel="inline"]:not([data-empty]), [data-thread-details-panel="popover"]',
  ) !== null;

async function renderWork(options: {
  readonly mode: "work" | "code";
  readonly host: Record<string, unknown> | null;
  readonly id: string;
  readonly guestShare?: ThreadGuestShare;
}) {
  surface.mode = options.mode;
  vi.stubEnv("VITE_ATUM_WORK_BUILD", "1");
  if (options.host) vi.stubGlobal("atumWork", options.host);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  document.documentElement.dataset.atumMode = options.mode;
  await page.viewport(1440, 900);
  const thread = {
    ...threadWithHistory(options.id, 1),
    title: "Release notes",
    ...(options.guestShare ? { guestShare: options.guestShare } : {}),
  };
  const environment = installFakeEnvironment([thread], { workStarters: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  const app = await render(<AppRoot router={router} />, { router: false });
  await expect.poll(() => document.querySelector(HEADER) !== null, { timeout: 15_000 }).toBe(true);
  return {
    thread,
    [Symbol.asyncDispose]: async () => {
      await app[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
      delete document.documentElement.dataset.atumMode;
      style.remove();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      surface.mode = "work";
    },
  };
}

const popover = () => document.querySelector('[data-thread-details-panel="popover"]');
const summaryToggle = () => page.getByRole("button", SUMMARY_TOGGLE).element() as HTMLElement;

/** Closes the Summary in both presentations, so each check starts from one known state. */
function closeSummary(threadId: ThreadId) {
  const ref = { environmentId: ENVIRONMENT_ID, threadId };
  useRightPanelStore.getState().setThreadPanelOpen(ref, "inline", false);
  useRightPanelStore.getState().setThreadPanelOpen(ref, "popover", false);
}

/** Closes an open Summary the way a person would: Escape on the card, or the toggle again. */
async function dismissSummary(viaKeyboard: boolean) {
  if (popover()) {
    await userEvent.keyboard("{Escape}");
  } else if (viaKeyboard) {
    summaryToggle().focus();
    await userEvent.keyboard(" ");
  } else {
    await userEvent.click(page.getByRole("button", SUMMARY_TOGGLE));
  }
  await expect.poll(summaryOpen).toBe(false);
}

/** The one Summary toggle sits in the thread header; pointer and keyboard both open the card. */
async function expectSummaryReachable(
  threadId: ThreadId,
  expectedPresentation: "inline" | "popover",
) {
  const toggle = page.getByRole("button", SUMMARY_TOGGLE);
  await expect.element(toggle).toBeVisible();
  closeSummary(threadId);
  await expect.poll(summaryOpen).toBe(false);
  expect(summaryToggle().closest(HEADER)).not.toBeNull();
  expect(summaryToggle().closest("[inert], [aria-hidden='true']")).toBeNull();
  expect(summaryToggle().tabIndex).toBeGreaterThanOrEqual(0);

  await userEvent.click(toggle);
  await expect.poll(summaryOpen).toBe(true);
  if (expectedPresentation === "popover") {
    const card = popover();
    expect(card).not.toBeNull();
    // The Summary card hangs from the thread header, not from the window's corner.
    const header = document.querySelector(HEADER)!.getBoundingClientRect();
    const rect = card!.getBoundingClientRect();
    expect(rect.top).toBeGreaterThanOrEqual(header.bottom - 1);
    expect(rect.top).toBeLessThan(header.bottom + 24);
    expect(rect.right).toBeLessThanOrEqual(header.right + 1);
  } else {
    expect(popover()).toBeNull();
  }
  await dismissSummary(false);

  // Keyboard reachability via Tab navigation from the sidebar (never direct .focus() on the toggle).
  const settingsGear = page.getByRole("button", { name: "Settings" }).element() as HTMLElement;
  settingsGear.focus();
  for (let step = 0; step < 30 && document.activeElement !== summaryToggle(); step += 1) {
    await userEvent.tab();
  }
  expect(document.activeElement).toBe(summaryToggle());
  await userEvent.keyboard("{Enter}");
  await expect.poll(summaryOpen).toBe(true);
  await dismissSummary(true);
}

// REQ-WORK-CHATS-UNIFIED-SHELL-01 S0: a host that names the thread in its title band gets one thread
// title, while the guest keeps the Summary toggle and the card's anchor.
it("drops Work's breadcrumb under a host that names the thread, keeping the Summary toggle", async () => {
  const reportSidebar = vi.fn(async (_snapshot: unknown) => {});
  await using work = await renderWork({
    mode: "work",
    host: { hostsThreadTitle: true, reportSidebar },
    id: "host-title-work",
  });
  await vi.waitFor(() =>
    expect(reportSidebar).toHaveBeenLastCalledWith(
      expect.objectContaining({
        thread: expect.objectContaining({ title: work.thread.title, repo: "No project" }),
      }),
    ),
  );
  await expect.element(breadcrumb()).not.toBeInTheDocument();
  expect(document.querySelector(HEADER)?.textContent ?? "").not.toContain(work.thread.title);

  // Right panel closed -> inline Summary card.
  await expectSummaryReachable(work.thread.id, "inline");

  // Right panel open -> popover Summary card anchored to the header.
  toggleAtumRightPanel();
  await expect
    .poll(
      () =>
        document
          .querySelector('[data-atum-panel-split] > [data-preview-panel-mode="inline"]')
          ?.getBoundingClientRect().width ?? 0,
    )
    .toBeGreaterThan(300);
  await expectSummaryReachable(work.thread.id, "popover");
  await expect.element(breadcrumb()).not.toBeInTheDocument();
  toggleAtumRightPanel();
});

it("keeps GuestShareIndicator and Stop sharing visible in hosted Work mode while hiding the breadcrumb", async () => {
  await using _work = await renderWork({
    mode: "work",
    host: { hostsThreadTitle: true, reportSidebar: vi.fn(async () => {}) },
    id: "host-title-guest-share",
    guestShare: {
      id: "share-1" as GuestShareId,
      host: "mac.example.test",
      createdAt: "2026-12-08T00:00:00.000Z",
      expiresAt: "2099-12-08T00:00:00.000Z",
      guestName: "Alex",
      messages: [],
    },
  });
  await expect.element(breadcrumb()).not.toBeInTheDocument();
  const stopSharing = page.getByRole("button", { name: "Stop sharing" });
  await expect.element(stopSharing).toBeVisible();
  expect((stopSharing.element() as HTMLElement).closest(HEADER)).not.toBeNull();
});

it("keeps the breadcrumb in Code mode under the same host", async () => {
  await using code = await renderWork({
    mode: "code",
    host: { hostsThreadTitle: true, reportSidebar: vi.fn(async () => {}) },
    id: "host-title-code",
  });
  await expect.element(breadcrumb()).toMatchTextContent(/Release notes/);
  await expect
    .element(page.getByRole("button", { name: `Thread actions for ${code.thread.title}` }))
    .toBeVisible();
  await expect.element(page.getByRole("button", SUMMARY_TOGGLE)).toBeVisible();
});

it.each([
  ["an older host", "older", { reportSidebar: vi.fn(async () => {}) }],
  [
    "a host that declines",
    "declines",
    { hostsThreadTitle: false, reportSidebar: vi.fn(async () => {}) },
  ],
  ["no host", "none", null],
] as const)("keeps Work's breadcrumb for %s", async (_label, key, host) => {
  await using _work = await renderWork({ mode: "work", host, id: `host-title-fallback-${key}` });
  await expect.element(breadcrumb()).toMatchTextContent(/No project\s*\/\s*Release notes/);
  await expect.element(page.getByRole("button", SUMMARY_TOGGLE)).toBeVisible();
});
