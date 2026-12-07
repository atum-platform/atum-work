import { EnvironmentId, MessageId, ThreadId, type AssistantCitation } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render, stubGlobal } from "../../../test/render";
import {
  assistantCitationFromLocation,
  assistantCitationNavigation,
} from "../../lib/assistantCitationNavigation";
import {
  acceptStoredReturnHref,
  startMainAppLocationTracking,
  useCloseAppModal,
  useNavigateToMainApp,
} from "./mainAppLocation";

const THREAD_PATH = "/environment-one/thread-one";

/** The Atum build flag and host bridge for one test, undone when it ends. */
function atumHost(build: "0" | "1", bridge?: unknown): Disposable {
  vi.stubEnv("VITE_ATUM_WORK_BUILD", build);
  const stubbed = bridge === undefined ? null : stubGlobal("atumWork", bridge);
  return {
    [Symbol.dispose]() {
      stubbed?.[Symbol.dispose]();
      vi.unstubAllEnvs();
    },
  };
}

const citation: AssistantCitation = {
  version: 1,
  environmentId: EnvironmentId.make("environment-one"),
  threadId: ThreadId.make("thread-one"),
  messageId: MessageId.make("assistant-one"),
  text: "quoted reply",
  start: 0,
  end: 12,
  prefix: "",
  suffix: "",
};

function ReturnControls() {
  const closeAppModal = useCloseAppModal();
  const navigateToMainApp = useNavigateToMainApp();
  return (
    <>
      <button type="button" onClick={() => void closeAppModal()}>
        Close modal
      </button>
      <button type="button" onClick={() => void closeAppModal({ reportClose: true })}>
        Close settings
      </button>
      <button type="button" onClick={() => void navigateToMainApp()}>
        Back to app
      </button>
    </>
  );
}

// The tracker records on onResolved, which the router emits only once React commits the page.
async function settled(router: AnyRouter, navigation: Promise<void>) {
  await navigation;
  await vi.waitFor(() =>
    expect(router.state.resolvedLocation?.href).toBe(router.state.location.href),
  );
}

describe("main app return location", () => {
  it("closes Usage without leaving the current document when the app started with history", async () => {
    await using screen = await render(<ReturnControls />, { router: "/" });
    const router = screen.router!;
    await settled(router, router.navigate({ href: THREAD_PATH }));
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
    using go = vi.spyOn(router.history, "go");

    await settled(router, router.navigate({ href: "/usage" }));
    await userEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(THREAD_PATH));
    expect(go).not.toHaveBeenCalled();
  });

  it("returns to the thread without re-opening the quote source it was opened at", async () => {
    await using screen = await render(<ReturnControls />, { router: THREAD_PATH });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };

    const returnLocation = async (from: string, control: string) => {
      await settled(router, router.navigate(assistantCitationNavigation(citation, null)));
      expect(assistantCitationFromLocation(router.state.location.href)).toEqual(citation);
      await settled(router, router.navigate({ href: from }));
      await userEvent.click(screen.getByRole("button", { name: control }));
      await vi.waitFor(() => expect(router.state.location.pathname).toBe(THREAD_PATH));
      return router.state.location.href;
    };

    const closingUsage = await returnLocation("/usage", "Close modal");
    const sidebarBack = await returnLocation("/pull-requests", "Back to app");

    expect({ closingUsage, sidebarBack }).toEqual({
      closingUsage: THREAD_PATH,
      sidebarBack: THREAD_PATH,
    });
  });

  it("leaves no stop on Settings for history back after it closes", async () => {
    const otherThreadPath = "/environment-one/thread-two";
    await using screen = await render(<ReturnControls />, { router: THREAD_PATH });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };

    await settled(router, router.navigate({ href: otherThreadPath }));
    await settled(router, router.navigate({ href: "/settings/general" }));
    await userEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(otherThreadPath));

    router.history.forward();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(otherThreadPath));
    router.history.back();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(THREAD_PATH));
    router.history.forward();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(otherThreadPath));
    router.history.forward();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(otherThreadPath));
  });
});

describe("Atum: the Settings close report", () => {
  function stubHost(router: AnyRouter) {
    const landedOn: string[] = [];
    const reportSettingsClosed = vi.fn(() => {
      landedOn.push(router.state.location.pathname);
    });
    const host = atumHost("1", { reportSettingsClosed });
    return { landedOn, reportSettingsClosed, [Symbol.dispose]: () => host[Symbol.dispose]() };
  }

  it("reports once, on the close's own target, never on the history stop before it", async () => {
    const otherThreadPath = "/environment-one/thread-two";
    await using screen = await render(<ReturnControls />, { router: THREAD_PATH });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
    using host = stubHost(router);

    await settled(router, router.navigate({ href: otherThreadPath }));
    await settled(router, router.navigate({ href: "/settings/general" }));
    await settled(router, router.navigate({ href: "/settings/providers" }));
    await userEvent.click(screen.getByRole("button", { name: "Close settings" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(otherThreadPath));
    await vi.waitFor(() => expect(host.reportSettingsClosed).toHaveBeenCalledOnce());
    expect(host.landedOn).toEqual([otherThreadPath]);

    // Later movement that is not a Settings close reports nothing more.
    router.history.back();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(THREAD_PATH));
    router.history.forward();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(otherThreadPath));
    expect(host.reportSettingsClosed).toHaveBeenCalledOnce();
  });

  it("does not report when a settings page opens a thread instead of closing", async () => {
    const archivedThreadPath = "/environment-one/archived-thread";
    await using screen = await render(<ReturnControls />, { router: THREAD_PATH });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
    using host = stubHost(router);

    await settled(router, router.navigate({ href: "/settings/archived" }));
    await settled(router, router.navigate({ href: archivedThreadPath }));
    expect(host.reportSettingsClosed).not.toHaveBeenCalled();

    // Usage closes without a report too: only the Settings dialog asks for one.
    await settled(router, router.navigate({ href: "/usage" }));
    await userEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(archivedThreadPath));
    expect(host.reportSettingsClosed).not.toHaveBeenCalled();
  });

  it("mirrors the return location to session storage in the Atum build only", async () => {
    sessionStorage.removeItem("atum.work.settingsReturnHref");
    await using screen = await render(<ReturnControls />, { router: THREAD_PATH });
    const router = screen.router!;
    {
      using _standalone = atumHost("0");
      const stopStandalone = startMainAppLocationTracking(router);
      stopStandalone();
      expect(sessionStorage.getItem("atum.work.settingsReturnHref")).toBeNull();
    }
    using _atum = atumHost("1");
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
    expect(sessionStorage.getItem("atum.work.settingsReturnHref")).toBe(THREAD_PATH);
    sessionStorage.removeItem("atum.work.settingsReturnHref");
  });
});

it.each([
  ["a thread", "/environment-one/thread-one?x=1", "/environment-one/thread-one?x=1"],
  ["a cross-origin address", "//evil.example/x", null],
  ["an absolute URL", "https://evil.example/x", null],
  ["a backslash trick", "/\\evil.example", null],
  ["a settings page", "/settings/general", null],
  ["a shell-less page", "/pair", null],
  ["nothing", null, null],
])("accepts only an app page as the stored way back: %s", (_name, stored, expected) => {
  expect(acceptStoredReturnHref(stored)).toBe(expected);
});
