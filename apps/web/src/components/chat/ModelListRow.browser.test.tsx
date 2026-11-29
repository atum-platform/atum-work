import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { Combobox, ComboboxList } from "../ui/combobox";
import { ModelListRow } from "./ModelListRow";
import { modelPickerModelKey } from "./modelPickerKeys";

const instanceId = ProviderInstanceId.make("codex");

function Row(props: { subtitle?: ReactNode; trailing?: ReactNode }) {
  return (
    <div className="w-80">
      <Combobox inline open items={[modelPickerModelKey(instanceId, "sol")]} filter={null}>
        <ComboboxList>
          <ModelListRow
            index={0}
            slug="sol"
            name="GPT-6.2 Sol"
            instanceId={instanceId}
            driverKind={ProviderDriverKind.make("codex")}
            providerDisplayName="Codex"
            isFavorite={false}
            isSelected={false}
            showInstanceBadge={false}
            onToggleFavorite={() => {}}
            subtitle={props.subtitle}
            trailing={props.trailing}
          />
        </ComboboxList>
      </Combobox>
    </div>
  );
}

it("keeps a row without slots on one line", async () => {
  await using screen = await render(<Row />, { router: false });
  await expect.element(screen.getByRole("option", { name: /GPT-6.2 Sol/ })).toBeVisible();
  expect(document.querySelector("[data-model-row-subtitle]")).toBeNull();
});

it("draws a subtitle under the name and a trailing slot before the star", async () => {
  await using screen = await render(
    <Row
      subtitle="≈ 40 Protons per reply"
      trailing={<span data-testid="mac-marks">2 Macs</span>}
    />,
    { router: false },
  );
  const option = screen.getByRole("option", { name: /GPT-6.2 Sol/ });
  await expect.element(option.getByText("≈ 40 Protons per reply")).toBeVisible();
  await expect.element(option.getByTestId("mac-marks")).toBeVisible();
  // The name line sits above the subtitle.
  const subtitleElement = document.querySelector("[data-model-row-subtitle]")!;
  const name = subtitleElement.previousElementSibling!.getBoundingClientRect();
  const subtitle = subtitleElement.getBoundingClientRect();
  expect(subtitle.top).toBeGreaterThanOrEqual(name.bottom - 1);
  const marks = option.getByTestId("mac-marks").element().getBoundingClientRect();
  const star = option.getByRole("button", { name: "Add to favorites" }).element();
  expect(marks.right).toBeLessThanOrEqual(star.getBoundingClientRect().left);
});
