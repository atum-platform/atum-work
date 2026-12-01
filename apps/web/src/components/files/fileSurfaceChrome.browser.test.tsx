import { useState } from "react";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";

import { FileSurfaceSubheader, SurfaceHeaderSlotContext } from "./fileSurfaceChrome";

function TabRow(props: { readonly fold: boolean; readonly foldable?: boolean }) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  return (
    <div>
      <div ref={setSlot} data-testid="tab-row-actions" />
      <SurfaceHeaderSlotContext value={props.fold ? slot : null}>
        <FileSurfaceSubheader
          {...(props.foldable === undefined ? {} : { foldable: props.foldable })}
          path={<span>reports / Q3.docx</span>}
          actions={<button type="button">Save file</button>}
        />
      </SurfaceHeaderSlotContext>
    </div>
  );
}

describe("FileSurfaceSubheader", () => {
  it("moves a file's actions into the tab row and drops its path row", async () => {
    await using screen = await render(<TabRow fold />);

    const tabRow = screen.container.querySelector("[data-testid='tab-row-actions']");
    await expect.poll(() => tabRow?.querySelector("button")?.textContent).toBe("Save file");
    expect(screen.container.querySelector("[data-surface-subheader]")).toBeNull();
    expect(screen.container.textContent).not.toContain("reports / Q3.docx");
  });

  it("keeps a folder's path row, whose crumbs navigate", async () => {
    await using screen = await render(<TabRow fold foldable={false} />);

    const row = screen.container.querySelector("[data-surface-subheader]");
    expect(row?.textContent).toContain("reports / Q3.docx");
    expect(row?.querySelector("button")?.textContent).toBe("Save file");
  });

  it("keeps the path row where the tab row takes no actions", async () => {
    await using screen = await render(<TabRow fold={false} />);

    const row = screen.container.querySelector("[data-surface-subheader]");
    expect(row?.textContent).toContain("reports / Q3.docx");
    expect(
      screen.container.querySelector("[data-testid='tab-row-actions']")?.childElementCount,
    ).toBe(0);
  });
});
