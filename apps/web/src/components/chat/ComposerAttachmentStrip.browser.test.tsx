import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import type { ComposerFileAttachment } from "../../composerDraftStore";
import { DraftId } from "../../composerDraftStore";
import { ComposerAttachButton, ComposerAttachmentFileList } from "./ComposerAttachmentStrip";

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

it("lays a right-to-left attached file name out right to left", async () => {
  const name = "تقرير المبيعات للربع الأول من السنة المالية الحالية.pdf";
  const file = {
    type: "file",
    id: "file-1",
    name,
    mimeType: "application/pdf",
    sizeBytes: 5,
    file: new File(["%PDF-"], name, { type: "application/pdf" }),
  } satisfies ComposerFileAttachment;
  await using screen = await render(
    <ComposerAttachmentFileList
      files={[file]}
      resolvedTheme="light"
      supportsAttachmentUploads={false}
      maxFileAttachmentBytes={null}
      fileStagingLimit={null}
      environmentId={EnvironmentId.make("environment")}
      attachmentDraftTarget={DraftId.make("draft")}
      canOperateThread
      onPreviewFile={() => {}}
      onRemoveFile={() => {}}
    />,
  );
  await expect.element(screen.getByText(name, { exact: true })).toHaveAttribute("dir", "rtl");
});
