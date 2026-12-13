import { describe, expect, it } from "vite-plus/test";

import { fileExplorerPreference, workEditableDocxPath } from "../components/files/filePreviewMode";

describe("file explorer preference", () => {
  it("opens Work documents without the file list and remembers each mode apart", () => {
    const work = fileExplorerPreference(true);
    const code = fileExplorerPreference(false);
    expect(work.openByDefault).toBe(false);
    expect(code.openByDefault).toBe(true);
    expect(work.storageKey).not.toBe(code.storageKey);
  });
});

describe("Work document editing", () => {
  const editable = {
    workMode: true,
    previewPath: "drafts/Untitled.docx",
    hostFile: false,
    canWriteFiles: true,
    binaryFileWrites: true,
  };

  it("edits a workspace .docx in Work and keeps the viewer everywhere else", () => {
    expect(workEditableDocxPath(editable)).toBe("drafts/Untitled.docx");
    expect(workEditableDocxPath({ ...editable, workMode: false })).toBeNull();
    expect(workEditableDocxPath({ ...editable, previewPath: "deck.pptx" })).toBeNull();
    expect(workEditableDocxPath({ ...editable, previewPath: null })).toBeNull();
    expect(workEditableDocxPath({ ...editable, hostFile: true })).toBeNull();
    expect(workEditableDocxPath({ ...editable, canWriteFiles: false })).toBeNull();
  });

  it("never sends bytes to a server that would write them as text", () => {
    expect(workEditableDocxPath({ ...editable, binaryFileWrites: false })).toBeNull();
  });
});
