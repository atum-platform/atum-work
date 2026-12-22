import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import type { EnvironmentOption } from "../components/BranchToolbar.logic";
import { normalizePeerEnvironments } from "./peerEnvironments.logic";
import { buildWorkMachinePickerModel } from "./workMachinePicker.logic";
import { WorkMachinePickerView } from "./WorkMachinePicker";

const LOCAL = EnvironmentId.make("env-air");
const MINI = EnvironmentId.make("env-mini");

const environments: ReadonlyArray<EnvironmentOption> = [
  { environmentId: LOCAL, projectId: null, label: "Local", isPrimary: true, machine: "laptop" },
  {
    environmentId: MINI,
    projectId: null,
    label: "NM’s Mac mini",
    isPrimary: false,
    machine: "mac-mini",
  },
];

const peers = normalizePeerEnvironments([
  { id: "studio", label: "Studio", reachable: false, status: "sleeping" },
  { id: "imac", label: "iMac", reachable: false, status: "needs_update" },
]);

function model(input: {
  readonly environments?: ReadonlyArray<EnvironmentOption>;
  readonly activeEnvironmentId?: EnvironmentId;
  readonly canChangeEnvironment?: boolean;
  readonly withPeers?: boolean;
}) {
  return buildWorkMachinePickerModel({
    environments: input.environments ?? environments,
    activeEnvironmentId: input.activeEnvironmentId ?? LOCAL,
    canChangeEnvironment: input.canChangeEnvironment ?? true,
    peers: input.withPeers === false ? [] : peers,
    connectedEnvironmentIds: new Set([LOCAL, MINI]),
    pairedEnvironmentIdByPeer: new Map(),
    localPriorityRank: null,
  });
}

const rowLabels = () =>
  page
    .getByRole("menuitemradio")
    .elements()
    .map((element) => element.textContent?.trim());

it("renders nothing for a single Mac with no peers", async () => {
  await using screen = await render(
    <WorkMachinePickerView
      model={model({ environments: environments.slice(0, 1), withPeers: false })}
      locale="en"
    />,
    { router: false },
  );
  expect(screen.container.querySelector("[data-work-machine-picker]")).toBeNull();
});

it("switches a draft to another Mac and shows unavailable Macs disabled with their status", async () => {
  const onEnvironmentChange = vi.fn();
  const onOpen = vi.fn();
  await using screen = await render(
    <WorkMachinePickerView
      model={model({})}
      locale="en"
      onEnvironmentChange={onEnvironmentChange}
      onOpen={onOpen}
    />,
    { router: false },
  );

  const trigger = screen.getByRole("button", { name: "Run on: This Mac" });
  await trigger.click();
  expect(onOpen).toHaveBeenCalledOnce();
  await expect
    .poll(rowLabels)
    .toEqual(["This Mac", "NM’s Mac mini", "iMacUpdate required", "StudioAsleep"]);
  await expect
    .element(page.getByRole("menuitemradio", { name: "Studio, Asleep" }))
    .toHaveAttribute("aria-disabled", "true");
  await expect
    .element(page.getByRole("menuitemradio", { name: "iMac, Update required" }))
    .toHaveAttribute("aria-disabled", "true");

  await userEvent.click(page.getByRole("menuitemradio", { name: "NM’s Mac mini" }));
  expect(onEnvironmentChange).toHaveBeenCalledWith(MINI);
});

it("keeps a started thread on its Mac: locked pill, other Macs not selectable", async () => {
  const onEnvironmentChange = vi.fn();
  await using screen = await render(
    <WorkMachinePickerView
      model={model({ activeEnvironmentId: MINI, canChangeEnvironment: false })}
      locale="en"
    />,
    { router: false },
  );
  const trigger = screen.getByRole("button", { name: "Run on: NM’s Mac mini" });
  await expect.element(trigger).toHaveAttribute("data-locked", "");
  await trigger.click();
  await expect
    .element(page.getByRole("menuitemradio", { name: "This Mac" }))
    .toHaveAttribute("aria-disabled", "true");
  await expect
    .element(page.getByRole("menuitemradio", { name: "NM’s Mac mini" }))
    .toHaveAttribute("aria-checked", "true");
  expect(onEnvironmentChange).not.toHaveBeenCalled();
});

it("shows the owner's order and whether a Mac is on, apart from why it cannot be used", async () => {
  const ranked = normalizePeerEnvironments([
    {
      id: "studio",
      label: "Studio",
      reachable: false,
      livenessState: "online",
      status: "unavailable",
      priorityRank: 1,
    },
    { id: "work", label: "Office Mac", livenessState: "offline", companyRestricted: true },
    { id: "old", label: "Old Air", reachable: false },
  ]);
  await using screen = await render(
    <WorkMachinePickerView
      model={buildWorkMachinePickerModel({
        environments: environments.slice(0, 1),
        activeEnvironmentId: LOCAL,
        canChangeEnvironment: true,
        peers: ranked,
        connectedEnvironmentIds: new Set([LOCAL]),
        pairedEnvironmentIdByPeer: new Map(),
        localPriorityRank: 2,
      })}
      locale="en"
      onEnvironmentChange={vi.fn()}
    />,
    { router: false },
  );
  await screen.getByRole("button", { name: "Run on: This Mac" }).click();
  await expect
    .poll(rowLabels)
    .toEqual([
      "Studio#1 · Online · Unavailable",
      "This Mac#2",
      "Office MacOffline · Company only",
      "Old AirStatus unknown",
    ]);
});

it("speaks Vietnamese and explains how to add a Mac when none is signed in", async () => {
  await using screen = await render(
    <WorkMachinePickerView model={model({ withPeers: false })} locale="vi" />,
    { router: false },
  );
  await screen.getByRole("button", { name: "Chạy trên: Máy Mac này" }).click();
  await expect
    .element(page.getByText("Đăng nhập Atum trên máy Mac khác để chạy Work hoặc Code trên máy đó."))
    .toBeVisible();
});
