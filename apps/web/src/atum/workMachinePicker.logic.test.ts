import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentOption } from "../components/BranchToolbar.logic";
import { normalizePeerEnvironments } from "./peerEnvironments.logic";
import { buildWorkMachinePickerModel } from "./workMachinePicker.logic";
import {
  WORK_MACHINE_PICKER_COPY,
  workMachinePickerCopy,
  workMachinePickerLocale,
} from "./workMachinePickerCopy";

const LOCAL = EnvironmentId.make("env-air");
const MINI = EnvironmentId.make("env-mini");

const thisMac: EnvironmentOption = {
  environmentId: LOCAL,
  projectId: null,
  label: "Local",
  isPrimary: true,
  machine: "laptop",
};
const mini: EnvironmentOption = {
  environmentId: MINI,
  projectId: null,
  label: "NM’s Mac mini",
  isPrimary: false,
  machine: "mac-mini",
};

const base = {
  activeEnvironmentId: LOCAL,
  canChangeEnvironment: true,
  peers: [],
  connectedEnvironmentIds: new Set<string>([LOCAL]),
  pairedEnvironmentIdByPeer: new Map<string, string>(),
  localPriorityRank: null,
};

describe("buildWorkMachinePickerModel", () => {
  it("stays hidden for one Mac with no peers", () => {
    const model = buildWorkMachinePickerModel({ ...base, environments: [thisMac] });
    expect(model.visible).toBe(false);
  });

  it("offers every connected machine on a draft, This Mac first and active", () => {
    const model = buildWorkMachinePickerModel({ ...base, environments: [thisMac, mini] });
    expect(model.visible).toBe(true);
    expect(model.locked).toBe(false);
    expect(model.active?.environmentId).toBe(LOCAL);
    expect(model.active?.label).toBeNull();
    expect(model.rows.map((row) => [row.label, row.selectable, row.status])).toEqual([
      [null, true, "available"],
      ["NM’s Mac mini", true, "available"],
    ]);
    expect(model.showSignInHint).toBe(true);
  });

  it("locks a started thread to its machine", () => {
    const model = buildWorkMachinePickerModel({
      ...base,
      activeEnvironmentId: MINI,
      canChangeEnvironment: false,
      environments: [thisMac, mini],
    });
    expect(model.locked).toBe(true);
    expect(model.active?.label).toBe("NM’s Mac mini");
    expect(model.rows.map((row) => row.selectable)).toEqual([false, true]);
  });

  it("shows sleeping, offline, updating and connecting Macs as disabled rows", () => {
    const peers = normalizePeerEnvironments([
      { id: "a", label: "Studio", reachable: false, status: "sleeping" },
      { id: "b", label: "Old Air", reachable: false, status: "offline" },
      { id: "c", label: "iMac", reachable: false, status: "needs_update" },
      {
        id: "d",
        label: "Mini",
        reachable: true,
        httpBaseUrl: "https://mini.tunnel.example",
        bootstrapToken: "t",
      },
    ]);
    const model = buildWorkMachinePickerModel({ ...base, environments: [thisMac], peers });
    expect(model.visible).toBe(true);
    expect(model.showSignInHint).toBe(false);
    expect(
      model.rows.filter((row) => !row.selectable).map((row) => [row.label, row.status]),
    ).toEqual([
      ["iMac", "needs_update"],
      ["Mini", "connecting"],
      ["Old Air", "offline"],
      ["Studio", "sleeping"],
    ]);
  });

  it("disables a sleeping peer even when its project is cached", () => {
    const peers = normalizePeerEnvironments([
      { id: "mini", label: "Mini", reachable: false, environmentId: MINI, status: "sleeping" },
    ]);
    const model = buildWorkMachinePickerModel({ ...base, environments: [mini, thisMac], peers });
    expect(model.rows.map((row) => [row.environmentId, row.status, row.selectable])).toEqual([
      [LOCAL, "available", true],
      [MINI, "sleeping", false],
    ]);
  });

  it("lists a paired peer once, as its environment, not again as a peer", () => {
    const peers = normalizePeerEnvironments([
      {
        id: "mini",
        label: "Mini",
        status: "ready",
        livenessState: "online",
        environmentId: MINI,
        wsBaseUrl: "wss://mini.tunnel.example",
        bootstrapExpiresAtMs: 4_102_444_800_000,
        reachable: true,
        httpBaseUrl: "https://mini.tunnel.example",
        bootstrapToken: "t",
      },
    ]);
    const model = buildWorkMachinePickerModel({
      ...base,
      environments: [thisMac, mini],
      peers,
      connectedEnvironmentIds: new Set([LOCAL, MINI]),
      pairedEnvironmentIdByPeer: new Map([["mini", MINI]]),
    });
    expect(model.rows).toHaveLength(2);
    expect(model.rows[1]?.selectable).toBe(true);
  });
});

describe("the owner's Mac order", () => {
  const STUDIO = EnvironmentId.make("env-studio");
  const manual: EnvironmentOption = {
    environmentId: EnvironmentId.make("env-linux"),
    projectId: null,
    label: "Linux box",
    isPrimary: false,
    pinned: true,
    machine: "server",
  };
  const peers = (ranks: Readonly<Record<string, number>>) =>
    normalizePeerEnvironments(
      ["mini", "studio", "imac"].map((id) => ({
        id,
        label: id,
        reachable: false,
        livenessState: id === "imac" ? "sleeping" : "online",
        status: id === "imac" ? "sleeping" : "connecting",
        environmentId: id === "mini" ? MINI : id === "studio" ? STUDIO : null,
        priorityRank: ranks[id],
      })),
    );
  const model = (localPriorityRank: number | null, ranks: Readonly<Record<string, number>>) =>
    buildWorkMachinePickerModel({
      ...base,
      activeEnvironmentId: MINI,
      environments: [thisMac, manual, mini],
      peers: peers(ranks),
      localPriorityRank,
    });
  const order = (built: ReturnType<typeof model>) =>
    built.rows.map((row) => [row.label ?? "This Mac", row.priorityRank]);

  it("sorts this Mac, catalogued Macs and other peers together, the rest after them", () => {
    expect(order(model(2, { mini: 1, imac: 3 }))).toEqual([
      ["NM’s Mac mini", 1],
      ["This Mac", 2],
      ["imac", 3],
      ["Linux box", null],
      ["studio", null],
    ]);
  });

  it("sorts again when only the order changed, keeping the active machine", () => {
    const before = model(2, { mini: 1 });
    const after = model(1, { mini: 2 });
    expect(order(after).slice(0, 2)).toEqual([
      ["This Mac", 1],
      ["NM’s Mac mini", 2],
    ]);
    expect(before.active?.environmentId).toBe(MINI);
    expect(after.active?.environmentId).toBe(MINI);
  });

  it("keeps the usual order without a saved one, and says nothing about a Mac it does not know", () => {
    const built = model(null, {});
    expect(order(built).map(([label]) => label)).toEqual([
      "This Mac",
      "Linux box",
      "NM’s Mac mini",
      "imac",
      "studio",
    ]);
    expect(built.rows.map((row) => [row.status, row.liveness])).toEqual([
      ["available", null],
      ["available", null],
      ["reconnecting", "online"],
      ["sleeping", "asleep"],
      ["connecting", "online"],
    ]);
  });
});

describe("work machine picker copy", () => {
  it("ships the locked English and Vietnamese strings verbatim", () => {
    expect(WORK_MACHINE_PICKER_COPY).toEqual({
      runOn: { en: "Run on", vi: "Chạy trên" },
      chooseMachine: { en: "Choose which machine to work on", vi: "Chọn máy để làm việc" },
      thisMac: { en: "This Mac", vi: "Máy Mac này" },
      rank: { en: "#{rank}", vi: "#{rank}" },
      online: { en: "Online", vi: "Trực tuyến" },
      asleep: { en: "Asleep", vi: "Đang ngủ" },
      offline: { en: "Offline", vi: "Ngoại tuyến" },
      statusUnknown: { en: "Status unknown", vi: "Chưa rõ trạng thái" },
      companyOnly: { en: "Company only", vi: "Chỉ dùng cho công ty" },
      pairing: { en: "Pairing…", vi: "Đang ghép nối…" },
      reconnecting: { en: "Reconnecting…", vi: "Đang kết nối lại…" },
      updateRequired: { en: "Update required", vi: "Cần cập nhật" },
      unavailable: { en: "Unavailable", vi: "Không khả dụng" },
      signInHint: {
        en: "Sign in to Atum on another Mac to run Work or Code there.",
        vi: "Đăng nhập Atum trên máy Mac khác để chạy Work hoặc Code trên máy đó.",
      },
    });
  });

  it("reads Vietnamese for vi and English for every other app language", () => {
    expect(workMachinePickerLocale("vi")).toBe("vi");
    expect(workMachinePickerLocale("ja")).toBe("en");
    expect(workMachinePickerCopy("thisMac", workMachinePickerLocale("zh-Hant"))).toBe("This Mac");
  });
});
