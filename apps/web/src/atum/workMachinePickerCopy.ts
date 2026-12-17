// Locked EN and VI copy for REQ-WORK-CODE-MACHINE-PICKER-01 (Neon, 2026-12-17). Do not edit by
// hand: change the lock in docs/atum/work-desktop-peer-1217.md first. Other app languages read
// the English strings until they are locked.
export const WORK_MACHINE_PICKER_COPY = {
  runOn: { en: "Run on", vi: "Chạy trên" },
  chooseMachine: { en: "Choose which machine to work on", vi: "Chọn máy để làm việc" },
  thisMac: { en: "This Mac", vi: "Máy Mac này" },
  sleeping: { en: "Sleeping", vi: "Đang ngủ" },
  offline: { en: "Offline", vi: "Ngoại tuyến" },
  needsUpdate: { en: "Needs update", vi: "Cần cập nhật" },
  connecting: { en: "Connecting…", vi: "Đang kết nối…" },
  signInHint: {
    en: "Sign in to Atum on another Mac to run Work or Code there.",
    vi: "Đăng nhập Atum trên máy Mac khác để chạy Work hoặc Code trên máy đó.",
  },
} as const;

export type WorkMachinePickerCopyKey = keyof typeof WORK_MACHINE_PICKER_COPY;
export type WorkMachinePickerLocale = "en" | "vi";

export function workMachinePickerLocale(appLocale: string): WorkMachinePickerLocale {
  return appLocale === "vi" ? "vi" : "en";
}

export function workMachinePickerCopy(
  key: WorkMachinePickerCopyKey,
  locale: WorkMachinePickerLocale,
): string {
  return WORK_MACHINE_PICKER_COPY[key][locale];
}
