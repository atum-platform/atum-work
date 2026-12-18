export function readStorage(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Either a build-wide or a local opt-out disables a default-on Work studio. */
export function workStudioEnabled(key: string, buildValue: string | undefined): boolean {
  const disabled = (value: string | null | undefined) =>
    value === "0" || value?.toLowerCase() === "false";
  return !disabled(buildValue) && !disabled(readStorage(key));
}
