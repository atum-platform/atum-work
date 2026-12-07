import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { act, render, stubGlobal } from "../../test/render";
import { requestSettingsClose } from "../atum/hostSettings";
import { useCommitOnBlur } from "../hooks/useCommitOnBlur";
import { AppRouteModal } from "./AppRouteModal";
import { startMainAppLocationTracking } from "./sidebar/mainAppLocation";
import { Dialog, DialogPopup, DialogTitle } from "./ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";

vi.mock("./chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));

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

function CommitOnBlurField({ onCommit }: { onCommit: (next: string) => void }) {
  return <input aria-label="Instructions" {...useCommitOnBlur("", onCommit)} />;
}

describe("AppRouteModal", () => {
  it("commits a focused field when Esc closes it", async () => {
    const onCommit = vi.fn();
    await using _screen = await render(
      <AppRouteModal label="Settings">
        <CommitOnBlurField onCommit={onCommit} />
      </AppRouteModal>,
      { router: "/settings/general" },
    );

    await page.getByRole("textbox", { name: "Instructions" }).fill("Keep titles short");
    await userEvent.keyboard("{Escape}");

    expect(onCommit).toHaveBeenCalledWith("Keep titles short");
  });

  it("returns focus to the opener when Esc closes it", async () => {
    const opener = <button type="button">Open usage</button>;
    await using screen = await render(opener, { router: "/" });
    const openerButton = screen.getByRole("button", { name: "Open usage" });
    (openerButton.element() as HTMLElement).focus();

    await screen.rerender(
      <>
        {opener}
        <AppRouteModal label="Usage">
          <p>Usage</p>
        </AppRouteModal>
      </>,
    );
    await expect.element(page.getByRole("dialog", { name: "Usage" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");

    await expect.element(page.getByRole("dialog", { name: "Usage" })).not.toBeInTheDocument();
    await expect.element(openerButton).toHaveFocus();
  });

  it("stays open when Esc belongs to a modal outside Base UI", async () => {
    await using _screen = await render(
      <AppRouteModal label="Settings">
        <CommitOnBlurField onCommit={() => undefined} />
      </AppRouteModal>,
      { router: "/settings/general" },
    );
    const settings = page.getByRole("dialog", { name: "Settings" });
    // Base UI takes initial focus a frame after opening; let it land before Clerk's modal takes focus.
    await expect.element(settings).toHaveFocus();
    // Clerk renders its account modal in its own root and dismisses on a document Esc listener.
    const foreignModal = document.body.appendChild(document.createElement("input"));
    using _foreignModal = { [Symbol.dispose]: () => foreignModal.remove() };

    foreignModal.focus();
    await userEvent.keyboard("{Escape}");

    await expect.element(settings).toHaveAttribute("data-open");
  });
});

// A nested editor like the scheduled-task editor: it owns its draft and refuses to close while saving.
function NestedEditor({ saving = false }: { saving?: boolean }) {
  const [open, setOpen] = useState(true);
  return (
    <Dialog
      open={open}
      disablePointerDismissal
      onOpenChange={(next) => {
        if (!next && !saving) setOpen(false);
      }}
    >
      <DialogPopup>
        <DialogTitle>New task</DialogTitle>
        <input aria-label="Task name" />
      </DialogPopup>
    </Dialog>
  );
}

describe("AppRouteModal host close request (Atum Back)", () => {
  it("is absent for a dialog that is not Settings", async () => {
    await using _screen = await render(
      <AppRouteModal label="Usage">
        <p>Usage</p>
      </AppRouteModal>,
      { router: "/usage" },
    );
    await expect.element(page.getByRole("dialog", { name: "Usage" })).toBeVisible();
    expect(requestSettingsClose()).toBe("absent");
  });

  it("saves a typed field, closes by the dialog's own rules, and reports once it lands", async () => {
    const reportSettingsClosed = vi.fn();
    using _host = atumHost("1", { reportSettingsClosed });
    const onCommit = vi.fn();
    await using screen = await render(
      <AppRouteModal label="Work preferences" settings hosted>
        <CommitOnBlurField onCommit={onCommit} />
      </AppRouteModal>,
      { router: "/settings/general" },
    );
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(screen.router!) };
    const dialog = page.getByRole("dialog", { name: "Work preferences" });
    await expect.element(dialog).toHaveAttribute("data-host-framed");
    await page.getByRole("textbox", { name: "Instructions" }).fill("Keep titles short");

    // The field keeps focus: Back arrives from Atum's chrome, outside this document's key handling.
    expect(await act(() => requestSettingsClose())).toBe("closing");

    expect(onCommit).toHaveBeenCalledWith("Keep titles short");
    await expect.element(dialog).not.toBeInTheDocument();
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/"));
    await vi.waitFor(() => expect(reportSettingsClosed).toHaveBeenCalledOnce());
    // A repeated Back while the close finishes is the same close; once the route unmounts, absent.
    expect(requestSettingsClose()).toBe("closing");
    expect(reportSettingsClosed).toHaveBeenCalledOnce();
    await screen.unmount();
    expect(requestSettingsClose()).toBe("absent");
  });

  it("declines while a nested editor is open, keeping its draft and focusing it", async () => {
    await using _screen = await render(
      <AppRouteModal label="Work preferences" settings>
        <NestedEditor />
      </AppRouteModal>,
      { router: "/settings/scheduled-tasks" },
    );
    const editor = page.getByRole("dialog", { name: "New task" });
    await expect.element(editor).toBeVisible();
    // U8: Base UI marks the parent popup while a nested dialog is open.
    await expect
      .element(page.getByRole("dialog", { name: "Work preferences", includeHidden: true }))
      .toHaveAttribute("data-nested-dialog-open");
    await page.getByRole("textbox", { name: "Task name" }).fill("Daily digest");
    (document.activeElement as HTMLElement | null)?.blur();

    expect(await act(() => requestSettingsClose())).toBe("declined");

    await expect.element(editor).toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: "Task name" }))
      .toHaveValue("Daily digest");
    expect(
      (editor.element() as HTMLElement).contains(document.activeElement),
      "focus moves into the layer that declined",
    ).toBe(true);
    expect(
      page.getByRole("dialog", { name: "Work preferences", includeHidden: true }).elements(),
    ).toHaveLength(1);

    // Cancelling the editor by its own control makes the next Back go through.
    await userEvent.keyboard("{Escape}");
    await expect.element(editor).not.toBeInTheDocument();
    expect(await act(() => requestSettingsClose())).toBe("closing");
  });

  it("keeps declining while the nested editor is saving", async () => {
    await using _screen = await render(
      <AppRouteModal label="Work preferences" settings>
        <NestedEditor saving />
      </AppRouteModal>,
      { router: "/settings/scheduled-tasks" },
    );
    const editor = page.getByRole("dialog", { name: "New task" });
    await expect.element(editor).toBeVisible();
    expect(await act(() => requestSettingsClose())).toBe("declined");
    await userEvent.keyboard("{Escape}");
    expect(await act(() => requestSettingsClose())).toBe("declined");
    await expect.element(editor).toBeVisible();
  });

  it("declines while a Select dropdown is open above Work preferences, preserving focus in the popup", async () => {
    await using _screen = await render(
      <AppRouteModal label="Work preferences" settings hosted>
        <Select defaultValue="en">
          <SelectTrigger aria-label="Language">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="en">English</SelectItem>
            <SelectItem value="vi">Tiếng Việt</SelectItem>
          </SelectPopup>
        </Select>
      </AppRouteModal>,
      { router: "/settings/general" },
    );
    await page.getByRole("combobox", { name: "Language" }).click();
    const listbox = page.getByRole("listbox");
    await expect.element(listbox).toBeVisible();

    expect(await act(() => requestSettingsClose())).toBe("declined");

    await expect.element(listbox).toBeVisible();
    expect(
      (listbox.element() as HTMLElement).contains(document.activeElement),
      "focus stays in the active Select popup",
    ).toBe(true);
    expect(
      page.getByRole("dialog", { name: "Work preferences", includeHidden: true }).elements(),
    ).toHaveLength(1);

    await userEvent.keyboard("{Escape}");
    await expect.element(listbox).not.toBeInTheDocument();
    expect(await act(() => requestSettingsClose())).toBe("closing");
  });

  it("moves focus back into a blurred Select popup on Back so Escape closes only the dropdown", async () => {
    await using _screen = await render(
      <AppRouteModal label="Work preferences" settings hosted>
        <Select defaultValue="en">
          <SelectTrigger aria-label="Language">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="en">English</SelectItem>
            <SelectItem value="vi">Tiếng Việt</SelectItem>
          </SelectPopup>
        </Select>
      </AppRouteModal>,
      { router: "/settings/general" },
    );
    await page.getByRole("combobox", { name: "Language" }).click();
    const listbox = page.getByRole("listbox");
    await expect.element(listbox).toBeVisible();

    // Simulate focus leaving the option (e.g. clicking Atum chrome Back) before requestSettingsClose().
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);

    expect(await act(() => requestSettingsClose())).toBe("declined");
    expect(
      (listbox.element() as HTMLElement).contains(document.activeElement),
      "focus moves back into the open Select popup",
    ).toBe(true);

    // First Escape must dismiss only the Select dropdown, leaving Work preferences open.
    await userEvent.keyboard("{Escape}");
    await expect.element(listbox).not.toBeInTheDocument();
    await expect.element(page.getByRole("dialog", { name: "Work preferences" })).toBeVisible();

    // Next Back closes Work preferences cleanly.
    expect(await act(() => requestSettingsClose())).toBe("closing");
  });
});
