import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  WORK_DESIGN_FILE_EDIT_INTENT,
  WORK_DESIGN_GRANT_PARAM,
  WORK_DESIGN_RENDER_PARAM,
} from "@t3tools/shared/workDesignEdit";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { workEditableOfficePath } from "../../components/files/filePreviewMode";
import { filePreviewRenderer } from "../seams";
import {
  isEditableWorkHtml,
  isWorkDesignStudioEnabled,
  setWorkDesignStudioFlagForTests,
  WORK_DESIGN_STUDIO_FLAG,
} from "./workDesignStudioFlag";
import { workDesignEditSrc } from "./workDesignTransport";

const environmentId = EnvironmentId.make("environment-local");
const threadId = ThreadId.make("thread-design-unit");
const input = (relativePath: string) => ({
  environmentId,
  threadRef: { environmentId, threadId },
  resource: { _tag: "workspace-file" as const, threadId, path: `/w/${relativePath}` },
  cwd: "/w",
  relativePath,
  revision: "r1",
  previewSrc: "/api/assets/tok/Flyer.html?workspace-revision=r1",
  canEdit: true,
  fallback: null,
});

afterEach(() => setWorkDesignStudioFlagForTests(undefined));

describe("Work design studio flag and seam (plan 6.3 G-7, G-8)", () => {
  it("defaults on and falls back to the page preview when disabled", () => {
    expect(WORK_DESIGN_STUDIO_FLAG).toBe("work.designStudio.htmlEdit");
    expect(isWorkDesignStudioEnabled()).toBe(true);
    setWorkDesignStudioFlagForTests(false);
    expect(filePreviewRenderer(input("Flyer.html"), "work")).toBeNull();
  });

  it("mounts only for .html/.htm in Work mode; Code mode and .svg return null with the flag on", () => {
    expect(filePreviewRenderer(input("Flyer.html"), "work")).not.toBeNull();
    expect(filePreviewRenderer(input("site/Flyer.HTM"), "work")).not.toBeNull();
    expect(filePreviewRenderer(input("Flyer.html"), "code")).toBeNull();
    expect(filePreviewRenderer(input("Logo.svg"), "work")).toBeNull();
    expect(filePreviewRenderer({ ...input("Flyer.html"), canEdit: false }, "work")).toBeNull();
    expect(["a.html", "b.htm", "c.svg", "d.xhtml"].map(isEditableWorkHtml)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it("offers an HTML page for editing only in Work mode, with the flag, when it may write", () => {
    const base = {
      workMode: true,
      previewPath: "site/Flyer.html",
      hostFile: false,
      canWriteFiles: true,
      binaryFileWrites: true,
    };
    expect(workEditableOfficePath({ ...base, designStudio: true })).toBe("site/Flyer.html");
    expect(workEditableOfficePath(base)).toBeNull();
    expect(workEditableOfficePath({ ...base, designStudio: true, workMode: false })).toBeNull();
    expect(
      workEditableOfficePath({ ...base, designStudio: true, canWriteFiles: false }),
    ).toBeNull();
    expect(
      workEditableOfficePath({ ...base, designStudio: true, previewPath: "Logo.svg" }),
    ).toBeNull();
  });

  it("builds the edit URL from the same signed URL, with the server's parameter names", () => {
    const src = workDesignEditSrc("/api/assets/tok/Flyer.html?workspace-revision=r1", "a+b/c");
    const url = new URL(src, "http://local");
    expect(url.pathname).toBe("/api/assets/tok/Flyer.html");
    expect(url.searchParams.get("workspace-revision")).toBe("r1");
    expect(url.searchParams.get(WORK_DESIGN_RENDER_PARAM)).toBe(WORK_DESIGN_FILE_EDIT_INTENT);
    expect(url.searchParams.get(WORK_DESIGN_GRANT_PARAM)).toBe("a+b/c");
    expect(new URL(workDesignEditSrc("/api/assets/tok/F.html", "g"), "http://l").search).toBe(
      "?atum-render=file-edit&atum-edit-grant=g",
    );
  });
});
