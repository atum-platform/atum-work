import type {
  AssetResource,
  AtumSurfaceMode,
  EnvironmentId,
  RunId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { createElement, lazy, Suspense, type ReactNode } from "react";

import type { RightPanelSurface } from "../rightPanelStore";
import type { TurnDiffFileChange } from "../types";
import { isWorkModeHiddenSurface } from "./surfaceMode.logic";
import { WorkFileCards } from "./WorkPresentation";

const LazyWorkDocxEditor = lazy(() => import("../components/files/WorkDocxEditor"));

export interface FilePreviewSeamInput {
  readonly environmentId: EnvironmentId;
  readonly resource: AssetResource;
  readonly cwd: string;
  readonly relativePath: string;
  readonly revision: string | null;
  readonly refreshRevision?: number | undefined;
  readonly targetPage?: number | undefined;
  readonly navigationRequestId?: number | undefined;
  readonly canEdit?: boolean | undefined;
  readonly fallback: ReactNode;
  readonly loadingFallback?: ReactNode;
}

export interface ComposerExtrasConfig {
  readonly mode: "work";
  readonly workLanguage: true;
  readonly hideDeveloperControls: true;
  readonly showFolderPickerChip: true;
}

export interface SidebarRowFilterConfig {
  readonly mode: "work";
  readonly hideCodeBadges: true;
  readonly hideHiddenThreads: true;
  readonly workLanguage: true;
}

export type TimelineRowSeamInput =
  | {
      readonly kind: "changed-files";
      readonly runId: RunId;
      readonly files: ReadonlyArray<TurnDiffFileChange>;
      readonly totalCount: number;
      readonly hasGroups: boolean;
      readonly onOpen: (runId: RunId, filePath?: string) => void;
    }
  | {
      readonly kind: "work-toggle-label";
      readonly summary: string;
      readonly hiddenCount: number;
      readonly formatLabel: (summary: string, count: number) => string;
    }
  | {
      readonly kind: "work-approval";
      readonly approval: ReactNode;
    };

export function isEditableWorkDocx(relativePath: string): boolean {
  return relativePath.toLowerCase().endsWith(".docx");
}

/**
 * S-1 file preview seam: returns an Atum studio editor in Work mode, or `null` to fall through to
 * upstream's read-only viewer. Always returns `null` in Code mode.
 */
export function filePreviewRenderer(
  file: FilePreviewSeamInput,
  mode: AtumSurfaceMode,
): ReactNode | null {
  if (mode !== "work") return null;
  if (file.canEdit === false || !isEditableWorkDocx(file.relativePath)) return null;
  return createElement(
    Suspense,
    { fallback: file.loadingFallback ?? null },
    createElement(LazyWorkDocxEditor, {
      environmentId: file.environmentId,
      resource: file.resource,
      cwd: file.cwd,
      relativePath: file.relativePath,
      revision: file.revision,
      refreshRevision: file.refreshRevision,
      targetPage: file.targetPage,
      navigationRequestId: file.navigationRequestId,
      fallback: file.fallback,
    }),
  );
}

/**
 * S-1 panel surface seam: returns `true` when the surface should remain visible.
 * Always returns `true` (identity default) in Code mode.
 */
export function panelSurfaceFilter(
  surface: Pick<RightPanelSurface, "kind">,
  mode: AtumSurfaceMode,
): boolean {
  if (mode !== "work") return true;
  return !isWorkModeHiddenSurface(true, surface);
}

/** Filters panel surfaces for the current mode; returns the original array reference in Code mode. */
export function filterPanelSurfaces<T extends Pick<RightPanelSurface, "kind">>(
  surfaces: readonly T[],
  mode: AtumSurfaceMode,
): readonly T[] {
  if (mode !== "work") return surfaces;
  return surfaces.filter((surface) => panelSurfaceFilter(surface, mode));
}

const WORK_COMPOSER_EXTRAS: ComposerExtrasConfig = {
  mode: "work",
  workLanguage: true,
  hideDeveloperControls: true,
  showFolderPickerChip: true,
};

/**
 * S-1 composer seam: returns Work-mode composer flags, or `null` (identity default) in Code mode.
 */
export function composerExtras(mode: AtumSurfaceMode): ComposerExtrasConfig | null {
  return mode === "work" ? WORK_COMPOSER_EXTRAS : null;
}

const WORK_SIDEBAR_ROW_FILTER: SidebarRowFilterConfig = {
  mode: "work",
  hideCodeBadges: true,
  hideHiddenThreads: true,
  workLanguage: true,
};

/**
 * S-1 sidebar row seam: returns Work-mode row filter config, or `null` (identity default) in Code mode.
 */
export function sidebarRowFilter(mode: AtumSurfaceMode): SidebarRowFilterConfig | null {
  return mode === "work" ? WORK_SIDEBAR_ROW_FILTER : null;
}

/**
 * S-1 timeline row seam: returns Work-mode row presentation overrides, or `null` (identity default)
 * in Code mode so upstream timeline rows render untouched.
 */
export function timelineRowRenderer(
  row: TimelineRowSeamInput,
  mode: AtumSurfaceMode,
): ReactNode | null {
  if (mode !== "work") return null;
  switch (row.kind) {
    case "changed-files":
      if (row.hasGroups) return null;
      return createElement(WorkFileCards, {
        runId: row.runId,
        files: row.files,
        totalCount: row.totalCount,
        onOpen: row.onOpen,
      });
    case "work-toggle-label":
      return row.hiddenCount > 1 ? row.formatLabel(row.summary, row.hiddenCount) : null;
    case "work-approval":
      return row.approval;
  }
}

/**
 * S-1 W1b view-state sync seam slot. Identity no-op until W1b attaches server-backed
 * `WorkThreadViewState` synchronization.
 */
export function threadViewStateSync(
  _ref: ScopedThreadRef | null,
  _mode: AtumSurfaceMode = "code",
): null {
  return null;
}
