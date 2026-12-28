// Atum Work graft: inert `expo-updates` (Guideline 2.5.2, §4.2). Updates are disabled, so
// `isAppUpdateCheckAvailable` is false and no OTA request is ever made.
export const isEnabled = false;
export const isEmbeddedLaunch = true;
export const updateId = null;
export const channel = null;
export const runtimeVersion = null;

function unavailable(): Promise<never> {
  return Promise.reject(
    Object.assign(new Error("Updates are disabled in Atum."), { code: "ERR_UPDATES_DISABLED" }),
  );
}

export const checkForUpdateAsync = unavailable;
export const fetchUpdateAsync = unavailable;
export const reloadAsync = unavailable;

export async function readLogEntriesAsync(_maxAge?: number): Promise<never[]> {
  return [];
}

// oxlint-disable-next-line t3code/no-hookless-use-function -- Inert graft stand-in for the aliased hook; the name is the module's API.
export function useUpdates() {
  return {
    isUpdateAvailable: false,
    isUpdatePending: false,
    isChecking: false,
    isDownloading: false,
  };
}
