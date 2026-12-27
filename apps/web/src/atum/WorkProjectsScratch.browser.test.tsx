import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { setAppearanceMode } from "~/hooks/useTheme";
import stylesheet from "~/index.css?inline";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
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

// The Atum Work build with the open chat in Work mode.
vi.mock(import("~/atum/surfaceMode"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    isAtumWorkBuild: true,
    useActiveAtumSurfaceMode: () => "work" as const,
    useAtumSurfaceModeController: (...args) => ({
      ...actual.useAtumSurfaceModeController(...args),
      mode: "work" as const,
    }),
  };
});

const chipSelector = "[data-atum-work-project-row] [data-atum-work-project-chip]";

async function renderWorkScratchHome(): Promise<AsyncDisposableStack> {
  await using stack = new AsyncDisposableStack();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1440, 900);
  stack.defer(() => page.viewport(viewport.width, viewport.height));
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.documentElement.dataset.atumMode = "work";
  document.head.append(style);
  stack.defer(() => {
    delete document.documentElement.dataset.atumMode;
    style.remove();
    setAppearanceMode("system");
  });
  setAppearanceMode("light");
  // With starters on, the fake environment's one project is the no-project (scratch) home.
  stack.use(installFakeEnvironment([], { workStarters: true }));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-work-scratch");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-work-scratch"),
    });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  // AppRoot mounts its own router.
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await expect.element(page.getByRole("button", { name: "Write", exact: true })).toBeEnabled();
  return stack.move();
}

it("Work's no-project home names the chip Project or folder, above the starters", async () => {
  await using _home = await renderWorkScratchHome();

  const write = page.getByRole("button", { name: "Write", exact: true });
  await expect
    .poll(() => document.querySelector(chipSelector)?.textContent ?? "")
    .toContain("Project or folder");
  expect(document.querySelector(chipSelector)!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    write.element().getBoundingClientRect().top,
  );
  await expect.element(page.getByText("No sessions yet", { exact: true })).toBeVisible();
  const evidence = import.meta.env.VITE_COWORK_EVIDENCE;
  if (evidence) await page.screenshot({ path: `${evidence}/work-no-project-home-light.png` });
});

/** Visible footer controls that overlap one another or spill out of the footer. */
function footerCollisions(footer: HTMLElement): string[] {
  const bounds = footer.getBoundingClientRect();
  const controls = Array.from(footer.querySelectorAll<HTMLElement>("button")).filter(
    (control) =>
      control.getBoundingClientRect().width > 0 &&
      getComputedStyle(control).visibility !== "hidden",
  );
  const name = (control: HTMLElement) =>
    control.getAttribute("aria-label") ?? control.textContent?.trim() ?? control.tagName;
  const problems: string[] = [];
  controls.forEach((control, index) => {
    const rect = control.getBoundingClientRect();
    if (rect.left < bounds.left - 0.5 || rect.right > bounds.right + 0.5) {
      problems.push(`${name(control)} spills out of the footer`);
    }
    const truncates = control.matches(
      "[data-atum-work-project-chip], [data-chat-provider-model-picker]",
    );
    if (truncates && control.scrollWidth > control.clientWidth + 1) {
      problems.push(`${name(control)} overflows its own box`);
    }
    for (const other of controls.slice(index + 1)) {
      const otherRect = other.getBoundingClientRect();
      if (
        rect.left < otherRect.right - 0.5 &&
        otherRect.left < rect.right - 0.5 &&
        rect.top < otherRect.bottom - 0.5 &&
        otherRect.top < rect.bottom - 0.5
      ) {
        problems.push(`${name(control)} overlaps ${name(other)}`);
      }
    }
  });
  return problems;
}

it("Work's composer footer never overlaps itself when the panel is squeezed", async () => {
  await using _home = await renderWorkScratchHome();
  const column = document.querySelector<HTMLElement>("[data-chat-column]")!;
  const footer = document.querySelector<HTMLElement>("[data-chat-composer-footer]")!;
  const chip = () => document.querySelector<HTMLElement>(chipSelector)!;
  const evidence = import.meta.env.VITE_COWORK_EVIDENCE;

  for (const appearance of ["light", "dark"] as const) {
    setAppearanceMode(appearance);
    // The owner's squeeze: thread list and Browser open leave the centre panel this wide.
    for (const width of [280, 320, 400, 480, 600]) {
      column.style.flex = "none";
      column.style.width = `${width}px`;
      await expect.poll(() => footerCollisions(footer)).toEqual([]);
      expect(chip().textContent).toContain("Project or folder");
      if (evidence) {
        await page.screenshot({
          path: `${evidence}/work-composer-panel-${width}-${appearance}.png`,
          element: column,
        });
      }
    }
  }
});
