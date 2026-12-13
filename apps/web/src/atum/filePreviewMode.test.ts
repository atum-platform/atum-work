import { describe, expect, it } from "vite-plus/test";

import {
  fileExplorerPreference,
  workEditableOfficePath,
} from "../components/files/filePreviewMode";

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
    expect(workEditableOfficePath(editable)).toBe("drafts/Untitled.docx");
    expect(workEditableOfficePath({ ...editable, workMode: false })).toBeNull();
    expect(workEditableOfficePath({ ...editable, previewPath: "deck.pptx" })).toBeNull();
    expect(workEditableOfficePath({ ...editable, previewPath: null })).toBeNull();
    expect(workEditableOfficePath({ ...editable, hostFile: true })).toBeNull();
    expect(workEditableOfficePath({ ...editable, canWriteFiles: false })).toBeNull();
  });

  it("edits a workspace .xlsx only while the Sheets studio is on", () => {
    const workbook = { ...editable, previewPath: "Q4 Budget.xlsx" };
    expect(workEditableOfficePath(workbook)).toBeNull();
    expect(workEditableOfficePath({ ...workbook, sheetsStudio: false })).toBeNull();
    expect(workEditableOfficePath({ ...workbook, sheetsStudio: true })).toBe("Q4 Budget.xlsx");
    expect(workEditableOfficePath({ ...workbook, sheetsStudio: true, workMode: false })).toBeNull();
    expect(
      workEditableOfficePath({ ...workbook, previewPath: "data.csv", sheetsStudio: true }),
    ).toBeNull();
  });

  it("never sends bytes to a server that would write them as text", () => {
    expect(workEditableOfficePath({ ...editable, binaryFileWrites: false })).toBeNull();
  });
});
