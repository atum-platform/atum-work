/**
 * Atum Desktop's one Settings window, as seen from the embedded Work view (REQ-SETTINGS-STREAMLINE-01).
 *
 * Every check reads the build flag and the host bridge at call time, so a standalone T3 build, and a
 * Work runtime under an older Desktop that lacks these members, keep today's behavior.
 */

/** Closed list of Atum Settings sections Work may ask the host to open; no URL or free text crosses. */
export type HostSettingsTarget = "work" | "aiPlans";

function isAtumWorkHostBuild(): boolean {
  return import.meta.env.VITE_ATUM_WORK_BUILD === "1";
}

/** True when Atum draws the frame (bar, Back, address) around Work's settings pages. */
export function hostsSettingsFrame(): boolean {
  return isAtumWorkHostBuild() && globalThis.window?.atumWork?.hostsSettingsFrame === true;
}

/**
 * Focused provider setup: hosted, on Providers, with an explicit instance. There is no extra
 * parameter, so the sign-in return sanitizer (which keeps `instanceId` and the machine) brings the
 * person back to the same focused page.
 */
export function isFocusedProviderSetup(
  hosted: boolean,
  pathname: string,
  search: { readonly instanceId?: unknown },
): boolean {
  return hosted && pathname === "/settings/providers" && typeof search.instanceId === "string";
}

/** True when the host can open its own Settings on a section. */
export function canOpenHostSettings(): boolean {
  return isAtumWorkHostBuild() && typeof globalThis.window?.atumWork?.openSettings === "function";
}

/**
 * Asks Atum to open its Settings on `target`. Resolves false when the host is absent, refuses or
 * throws, so the caller falls back to Work's own page. Call it from the click handler itself: the
 * host only honors a request made with user activation.
 */
export async function openHostSettings(target: HostSettingsTarget): Promise<boolean> {
  const bridge = globalThis.window?.atumWork;
  const open = bridge?.openSettings;
  if (!isAtumWorkHostBuild() || typeof open !== "function") return false;
  try {
    return (await open.call(bridge, target)) === true;
  } catch {
    return false;
  }
}

/** Tells the host that Work's settings dialog finished an intentional close. */
export function reportSettingsClosedToHost(): void {
  const bridge = globalThis.window?.atumWork;
  const report = bridge?.reportSettingsClosed;
  if (!isAtumWorkHostBuild() || typeof report !== "function") return;
  void Promise.resolve()
    .then(() => report.call(bridge))
    .catch(() => undefined);
}

/** What a host Back asks of the mounted settings dialog. */
export type SettingsCloseAnswer = "closing" | "declined" | "absent";

let settingsCloseRequest: (() => Exclude<SettingsCloseAnswer, "absent">) | null = null;

/** The mounted settings dialog registers its own dismissal here; the returned function unregisters it. */
export function registerSettingsCloseRequest(
  request: () => Exclude<SettingsCloseAnswer, "absent">,
): () => void {
  settingsCloseRequest = request;
  return () => {
    if (settingsCloseRequest === request) settingsCloseRequest = null;
  };
}

/** Runs the dialog's own dismissal; `'absent'` when no settings dialog is mounted. */
export function requestSettingsClose(): SettingsCloseAnswer {
  return settingsCloseRequest?.() ?? "absent";
}

/** Session-scoped mirror of Settings' return location, so Back survives a sign-in reload. */
const SETTINGS_RETURN_HREF_STORAGE_KEY = "atum.work.settingsReturnHref";

export function storeSettingsReturnHref(href: string): void {
  if (!isAtumWorkHostBuild()) return;
  try {
    globalThis.sessionStorage?.setItem(SETTINGS_RETURN_HREF_STORAGE_KEY, href);
  } catch {
    // Storage can be unavailable; Back then falls back to T3's default.
  }
}

export function readStoredSettingsReturnHref(): string | null {
  if (!isAtumWorkHostBuild()) return null;
  try {
    return globalThis.sessionStorage?.getItem(SETTINGS_RETURN_HREF_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}
