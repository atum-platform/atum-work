import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render, stubGlobal } from "../../../test/render";
import { startMainAppLocationTracking } from "./mainAppLocation";
import { useCloseAppModal } from "../../atum/overrides/patchedMainAppLocation";

// Own file, with one case: the return location is module memory, and this needs a fresh document's.
const STORAGE_KEY = "atum.work.settingsReturnHref";
const THREAD_PATH = "/environment-one/thread-one";
const FOCUSED_PROVIDER = "/settings/providers?machine=this-mac&instanceId=codex";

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

function CloseSettings() {
  const closeAppModal = useCloseAppModal();
  return (
    <button type="button" onClick={() => void closeAppModal({ reportClose: true })}>
      Close settings
    </button>
  );
}

it("returns to the thread after a sign-in reload started the document on focused provider setup", async () => {
  const reportSettingsClosed = vi.fn();
  using _host = atumHost("1", { reportSettingsClosed });
  sessionStorage.setItem(STORAGE_KEY, THREAD_PATH);
  using _storage = { [Symbol.dispose]: () => sessionStorage.removeItem(STORAGE_KEY) };
  // The sign-in callback reloads straight onto the focused page: no earlier entry in this document.
  await using screen = await render(<CloseSettings />, { router: FOCUSED_PROVIDER });
  const router = screen.router!;
  using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };

  await userEvent.click(screen.getByRole("button", { name: "Close settings" }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(THREAD_PATH));
  await vi.waitFor(() => expect(reportSettingsClosed).toHaveBeenCalledOnce());
});
