import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { ComposerAttachButton } from "./ComposerAttachmentStrip";

function withWorkBuild(build: "0" | "1"): Disposable {
  vi.stubEnv("VITE_ATUM_WORK_BUILD", build);
  return {
    [Symbol.dispose]() {
      vi.unstubAllEnvs();
    },
  };
}

describe("ComposerAttachButton", () => {
  it("renders a plus icon in Atum Work builds and opens the file picker on click", async () => {
    using _build = withWorkBuild("1");
    const onOpenPicker = vi.fn();
    await using screen = await render(<ComposerAttachButton onOpenPicker={onOpenPicker} />, {
      router: false,
    });

    const button = screen.getByRole("button", { name: "Attach files" });
    await expect.element(button).toBeVisible();
    expect(screen.container.querySelector('[data-composer-attach-icon="plus"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-composer-attach-icon="paperclip"]')).toBeNull();

    await userEvent.click(button);
    expect(onOpenPicker).toHaveBeenCalledOnce();
  });

  it("keeps the paperclip icon outside Atum Work builds", async () => {
    using _build = withWorkBuild("0");
    await using screen = await render(<ComposerAttachButton onOpenPicker={vi.fn()} />, {
      router: false,
    });

    expect(
      screen.container.querySelector('[data-composer-attach-icon="paperclip"]'),
    ).not.toBeNull();
    expect(screen.container.querySelector('[data-composer-attach-icon="plus"]')).toBeNull();
  });
});
