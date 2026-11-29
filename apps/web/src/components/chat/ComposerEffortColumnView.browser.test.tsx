import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { ComposerEffortColumnView, type EffortLevel } from "./ComposerEffortColumnView";

const levels: ReadonlyArray<EffortLevel> = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium", isDefault: true },
  { id: "high", label: "High", description: "Thinks longest" },
];

function Column(props: { initial: string | null; locked?: boolean }) {
  const [selected, setSelected] = useState(props.initial);
  return (
    <div className="flex h-80 w-48 flex-col">
      <ComposerEffortColumnView
        heading="Reasoning"
        modelLabel="6.2 Sol"
        levels={levels}
        selectedId={selected}
        onSelect={setSelected}
        locked={props.locked}
        lockedNote="Ultrathink is in the prompt"
      />
    </div>
  );
}

it("lists plain levels as one radio group and selects on click", async () => {
  await using screen = await render(<Column initial="low" />, { router: false });
  const group = screen.getByRole("radiogroup", { name: "Reasoning" });
  await expect.element(group).toBeVisible();
  await expect.element(screen.getByText("6.2 Sol")).toBeVisible();
  await expect
    .element(screen.getByRole("radio", { name: "Low" }))
    .toHaveAttribute("aria-checked", "true");
  // The default level says so while another is selected.
  await expect
    .element(screen.getByRole("radio", { name: /Medium/ }).getByText("Default"))
    .toBeVisible();
  await screen.getByRole("radio", { name: /High/ }).click();
  await expect
    .element(screen.getByRole("radio", { name: /High/ }))
    .toHaveAttribute("aria-checked", "true");
  // The selected level holds the column's one tab stop, and Up moves to the level above.
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(screen.getByRole("radio", { name: /Medium/ })).toHaveFocus();
});

it("keeps the first level as the tab stop when the selection is not listed", async () => {
  await using screen = await render(<Column initial="ultra" />, { router: false });
  await expect.element(screen.getByRole("radio", { name: "Low" })).toHaveAttribute("tabindex", "0");
  await expect
    .element(screen.getByRole("radio", { name: /High/ }))
    .toHaveAttribute("tabindex", "-1");
});

it("locks the levels under a note", async () => {
  await using screen = await render(<Column initial="medium" locked />, { router: false });
  await expect.element(screen.getByText("Ultrathink is in the prompt")).toBeVisible();
  await expect.element(screen.getByRole("radio", { name: "Low" })).toBeDisabled();
});

it("says the model has no effort levels when it has none", async () => {
  await using _screen = await render(<ComposerEffortColumnView heading="Effort" />, {
    router: false,
  });
  await expect.element(page.getByText("No effort levels")).toBeVisible();
});
