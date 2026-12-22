// Locked EN and VI copy (Neon): REQ-WORK-CODE-MACHINE-PICKER-01, and the statuses and rank of
// REQ-MULTIMAC-T3-FAILOVER-01. Do not edit by hand: change the lock in
// docs/atum/work-desktop-peer-1217.md first. Other app languages read English until locked.
export const WORK_MACHINE_PICKER_COPY = {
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
