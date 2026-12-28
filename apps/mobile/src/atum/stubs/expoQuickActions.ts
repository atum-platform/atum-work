// Atum Work graft: inert `expo-quick-actions` (§1.4). Home-screen shortcuts belong to Atum.
export const initial = undefined;
export const maxCount = 0;

export async function setItems(_items?: unknown[]): Promise<void> {}

export async function isSupported(): Promise<boolean> {
  return false;
}

export function addListener(_listener: unknown) {
  return { remove: () => {} };
}
