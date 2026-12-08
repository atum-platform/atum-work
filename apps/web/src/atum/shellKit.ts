// Loaded only by the Atum build (main.tsx), so standalone T3 bundles none of it.
import "./shell-kit/atum-shell.css";
import "./workShell.css";

import { applyAtumShellMaterial } from "./shellMaterial";

/**
 * Before first paint: the window's material, and the Atum mode the Kit's T3 bridge is scoped to (the open
 * chat sets its own mode later; until then Work is the Atum build's default, as `surfaceMode` starts).
 */
export function bootAtumShell(root: HTMLElement = document.documentElement): void {
  applyAtumShellMaterial(root);
  root.dataset.atumMode ??= "work";
}
