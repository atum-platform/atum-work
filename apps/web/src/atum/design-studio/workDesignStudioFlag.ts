import { workStudioEnabled } from "../studios/workStudioFlag";

export const WORK_DESIGN_STUDIO_FLAG = "work.designStudio.htmlEdit";

let override: boolean | undefined;

export function isWorkDesignStudioEnabled(): boolean {
  return (
    override ??
    workStudioEnabled(
      WORK_DESIGN_STUDIO_FLAG,
      import.meta.env.VITE_WORK_DESIGN_STUDIO_HTML_EDIT as string | undefined,
    )
  );
}

export function setWorkDesignStudioFlagForTests(value: boolean | undefined): void {
  override = value;
}

/** `.html` and `.htm` only. `.svg` stays view-only with agent edits (G-8). */
export function isEditableWorkHtml(relativePath: string): boolean {
  return /\.html?$/iu.test(relativePath);
}
