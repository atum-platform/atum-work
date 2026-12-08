import shell from "./shell-kit/atum-shell.json";

/** `window.atumWork.shell` (atum-desktop electron/work/sidecar/shell-contract.ts): static, read-only. */
export interface AtumWorkShellInfo {
  /** The Kit shell contract (`atum-shell.json` `version`) the host's sheet carries. */
  readonly version: number;
  /** The window material: the vibrancy material's name, or opaque. */
  readonly material: string;
}

/** The host's shell info when it speaks this sheet's contract; older hosts (no `shell`) and other versions read null. */
export function readAtumWorkShell(
  info: AtumWorkShellInfo | undefined = globalThis.window?.atumWork?.shell,
): AtumWorkShellInfo | null {
  return typeof info === "object" && info !== null && info.version === shell.version ? info : null;
}

/**
 * Marks the root the way the desktop marks its own (`applyMatrixMaterial`): the material's name under
 * vibrancy, and no attribute at all when opaque, because the sheet keys its tints on the attribute's
 * presence. Reduce Transparency is the sheet's own media query.
 */
export function applyAtumShellMaterial(
  root: HTMLElement = document.documentElement,
  info: AtumWorkShellInfo | null = readAtumWorkShell(),
): void {
  if (info?.material === shell.material.values.vibrancy) {
    root.setAttribute(shell.material.attribute, info.material);
  } else {
    root.removeAttribute(shell.material.attribute);
  }
}

/**
 * Inside a host that shares the shell sheet, the host's appearance governs light and dark: the host drives
 * this view's color scheme, and the shared cards must never disagree with the frame painted around them.
 */
export function hostGovernsAppearance(): boolean {
  return readAtumWorkShell() !== null;
}
