import type { ScopedThreadRef } from "@t3tools/contracts";

export const RIGHT_PANEL_STORAGE_KEY = "t3code:right-panel-state:v2";
export const RIGHT_PANEL_STORAGE_VERSION = 17;

export function stripWorkFileReveal<T extends { readonly kind: string }>(surface: T): T {
  if (surface.kind !== "file") return surface;
  const candidate = surface as T & {
    readonly revealTarget?: unknown;
    readonly refreshRevision?: unknown;
  };
  if (candidate.revealTarget === undefined && candidate.refreshRevision === undefined) {
    return surface;
  }
  const { revealTarget: _target, refreshRevision: _refresh, ...rest } = candidate;
  return rest as unknown as T;
}

export function isValidPersistedFileSurface(surface: {
  readonly id?: unknown;
  readonly relativePath?: unknown;
}): boolean {
  return (
    typeof surface.id === "string" &&
    (surface.id.startsWith("file:") || surface.id.startsWith("attachment:")) &&
    typeof surface.relativePath === "string" &&
    surface.relativePath.trim().length > 0
  );
}

const threadRemovedListeners = new Set<(ref: ScopedThreadRef) => void>();

export function onRightPanelThreadRemoved(listener: (ref: ScopedThreadRef) => void): () => void {
  threadRemovedListeners.add(listener);
  return () => {
    threadRemovedListeners.delete(listener);
  };
}

export function notifyRightPanelThreadRemoved(ref: ScopedThreadRef): void {
  for (const listener of threadRemovedListeners) listener(ref);
}
