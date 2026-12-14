import type {
  AssetResource,
  AtumSurfaceMode,
  EnvironmentId,
  RunId,
  ScopedThreadRef,
  WorkPanelHighlightTarget,
} from "@t3tools/contracts";
import { createElement, lazy, Suspense, type ReactNode } from "react";

import type { RightPanelSurface } from "../rightPanelStore";
import type { TurnDiffFileChange } from "../types";
import { isWorkModeHiddenSurface } from "./surfaceMode.logic";
import { WorkFileNotices, type WorkFileNoticesProps } from "./WorkFileNotices";
import { WorkMissingFileState, type WorkMissingFileStateProps } from "./WorkMissingFileState";
import { currentWorkCoworkCopy } from "./workCoworkW2bCopy";
import { openWorkVersionHistory } from "./workVersionHistory";
import { WorkFileCards } from "./WorkPresentation";
import { selectWorkFileDocumentTitle, useWorkFileViewStore } from "./workPanel";
import { attachLiveWorkThreadViewStateSync } from "./workPanelTransport";
import { isWorkDocsStudioEnabled } from "./studios/workDocsStudioFlag";
import { isWorkSheetsStudioEnabled } from "./studios/workSheetsStudioFlag";
import { isWorkSlidesStudioEnabled } from "./studios/workSlidesStudioFlag";
import WorkSlidesStudio from "./studios/WorkSlidesStudio";
import {
  isEditableWorkHtml,
  isWorkDesignStudioEnabled,
} from "./design-studio/workDesignStudioFlag";

const LazyWorkDocxEditor = lazy(() => import("../components/files/WorkDocxEditor"));
const LazyWorkDocsStudio = lazy(() => import("./studios/WorkDocsStudio"));
const LazyWorkSheetsStudio = lazy(() => import("./studios/WorkSheetsStudio"));
const LazyWorkDesignStudio = lazy(() => import("./design-studio/WorkDesignStudio"));

export interface FilePreviewSeamInput {
  readonly environmentId: EnvironmentId;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly resource: AssetResource;
  readonly cwd: string;
  readonly relativePath: string;
  readonly revision: string | null;
  readonly refreshRevision?: number | undefined;
  readonly initialPage?: number | undefined;
  readonly targetPage?: number | undefined;
  /** 1-based slide a `work_open_file` request shows (presentations). */
  readonly targetSlide?: number | undefined;
  readonly highlight?: WorkPanelHighlightTarget | undefined;
  readonly navigationRequestId?: number | undefined;
  readonly canEdit?: boolean | undefined;
  /** HTML pages: the preview frame's signed URL with its revision, its key and title. */
  readonly previewSrc?: string | null | undefined;
  readonly documentKey?: string | undefined;
  readonly title?: string | undefined;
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

/** `.xlsx` only: `.csv` and `.tsv` stay on upstream's delimited-table preview. */
export function isEditableWorkXlsx(relativePath: string): boolean {
  return relativePath.toLowerCase().endsWith(".xlsx");
}

/** `.pptx` only: `.ppt`, `.odp` and other decks stay on upstream's presentation viewer. */
export function isEditableWorkPptx(relativePath: string): boolean {
  return relativePath.toLowerCase().endsWith(".pptx");
}

/**
 * S-1 file preview seam: an Atum studio in Work mode, else `null` (upstream's viewer; always in
 * Code mode). `.docx`: Docs studio or EigenPal. `.xlsx`, `.pptx` and `.html`: their studios only
 * with their flags (`work.sheetsStudio.betterOffice`, `.slidesStudio.…`, `designStudio.htmlEdit`).
 */
export function filePreviewRenderer(
  file: FilePreviewSeamInput,
  mode: AtumSurfaceMode,
): ReactNode | null {
  if (mode !== "work" || file.canEdit === false) return null;
  // `.html`/`.htm`: the design studio (plan 6.3) only with `work.designStudio.htmlEdit`; `.svg`
  // never matches and stays view-only (G-8).
  if (isEditableWorkHtml(file.relativePath)) {
    if (!isWorkDesignStudioEnabled()) return null;
    return createElement(
      Suspense,
      { fallback: file.loadingFallback ?? null },
      createElement(LazyWorkDesignStudio, {
        key: JSON.stringify([
          file.environmentId,
          file.threadRef?.threadId,
          file.cwd,
          file.relativePath,
          file.documentKey,
        ]),
        environmentId: file.environmentId,
        threadRef:
          file.threadRef ??
          ("threadId" in file.resource
            ? { environmentId: file.environmentId, threadId: file.resource.threadId }
            : undefined),
        resource: file.resource,
        cwd: file.cwd,
        relativePath: file.relativePath,
        revision: file.revision,
        refreshRevision: file.refreshRevision,
        previewSrc: file.previewSrc ?? null,
        documentKey: file.documentKey ?? file.relativePath,
        title: file.title ?? file.relativePath,
        highlight: file.highlight,
        navigationRequestId: file.navigationRequestId,
        fallback: file.fallback,
      }),
    );
  }
  const sheets = isEditableWorkXlsx(file.relativePath);
  const slides = isEditableWorkPptx(file.relativePath);
  if (
    slides
      ? !isWorkSlidesStudioEnabled()
      : sheets
        ? !isWorkSheetsStudioEnabled()
        : !isEditableWorkDocx(file.relativePath)
  )
    return null;
  const editorProps = {
    environmentId: file.environmentId,
    threadRef:
      file.threadRef ??
      ("threadId" in file.resource
        ? { environmentId: file.environmentId, threadId: file.resource.threadId }
        : undefined),
    resource: file.resource,
    cwd: file.cwd,
    relativePath: file.relativePath,
    revision: file.revision,
    refreshRevision: file.refreshRevision,
    initialPage: file.initialPage,
    targetPage: file.targetPage,
    highlight: file.highlight,
    navigationRequestId: file.navigationRequestId,
    fallback: file.fallback,
  };
  if (slides) {
    const { initialPage: _page, targetPage: _target, ...slidesProps } = editorProps;
    // Keep the refusal boundary outside the lazy editor chunk so a failed import is counted too.
    return createElement(WorkSlidesStudio, {
      ...slidesProps,
      targetSlide: file.targetSlide,
      loadingFallback: file.loadingFallback,
    });
  }
  if (sheets) {
    const { initialPage: _page, targetPage: _target, ...sheetsProps } = editorProps;
    return createElement(
      Suspense,
      { fallback: file.loadingFallback ?? null },
      createElement(LazyWorkSheetsStudio, {
        ...sheetsProps,
        loadingFallback: file.loadingFallback,
      }),
    );
  }
  return createElement(
    Suspense,
    { fallback: file.loadingFallback ?? null },
    isWorkDocsStudioEnabled()
      ? createElement(LazyWorkDocsStudio, {
          ...editorProps,
          loadingFallback: file.loadingFallback,
        })
      : createElement(LazyWorkDocxEditor, editorProps),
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
 * S-1 W1b view-state sync seam. Returns `null` in Code mode (identity default) and a
 * lifecycle handle in Work mode that attaches server-backed `ThreadWorkspaceState` sync.
 */
export interface ThreadViewStateSyncHandle {
  readonly ref: ScopedThreadRef;
  readonly mode: "work";
  readonly attach: () => () => void;
}

export function threadViewStateSync(
  ref: ScopedThreadRef | null,
  mode: AtumSurfaceMode = "code",
): ThreadViewStateSyncHandle | null {
  if (mode !== "work" || ref === null) return null;
  return {
    ref,
    mode: "work",
    attach: () => {
      const controller = attachLiveWorkThreadViewStateSync(ref);
      return () => controller.dispose();
    },
  };
}

/**
 * S-1 W1b tab title seam: in Work mode returns the extracted document title with the filename
 * as tooltip when available; in Code mode returns `null` (identity default).
 */
export function fileTabTitle(
  input: {
    readonly threadRef: ScopedThreadRef | null | undefined;
    readonly relativePath: string;
    readonly documentTitle?: string | undefined;
  },
  mode: AtumSurfaceMode,
): { readonly title: string; readonly tooltip: string } | null {
  if (mode !== "work") return null;
  const basename = input.relativePath.slice(
    Math.max(input.relativePath.lastIndexOf("/"), input.relativePath.lastIndexOf("\\")) + 1,
  );
  const resolvedTitle =
    input.documentTitle ??
    selectWorkFileDocumentTitle(
      useWorkFileViewStore.getState().byFileKey,
      input.threadRef,
      input.relativePath,
    );
  const trimmed = resolvedTitle?.trim();
  if (!trimmed || trimmed.length === 0) return null;
  return {
    title: trimmed,
    tooltip: basename || input.relativePath,
  };
}

/**
 * S-1 W1b missing-file tab seam: renders honest moved-or-deleted state in Work mode with
 * Find in Drive + Close actions; returns `null` in Code mode (identity default).
 */
export function missingFileRenderer(
  input: WorkMissingFileStateProps,
  mode: AtumSurfaceMode,
): ReactNode | null {
  if (mode !== "work") return null;
  return createElement(WorkMissingFileState, input);
}

/**
 * S-1 W2b file notices seam: in Work mode renders the live-edit hold notice, the replacement
 * banner and the Version history drawer above an open workspace file; `null` in Code mode.
 */
export function workFileNotices(input: WorkFileNoticesProps, mode: AtumSurfaceMode): ReactNode {
  if (mode !== "work") return null;
  return createElement(WorkFileNotices, {
    key: `${input.threadRef.threadId}:${input.relativePath}`,
    ...input,
  });
}

export const WORK_VERSION_HISTORY_TAB_ACTION = "work-version-history";

/**
 * S-1 W2b tab menu seam: the "Version history" item for a Work workspace file tab, or `null`
 * (nothing added) in Code mode and for other tabs.
 */
export function workFileTabMenuItem(
  input: {
    readonly threadRef: ScopedThreadRef | null | undefined;
    readonly surface: RightPanelSurface;
  },
  mode: AtumSurfaceMode,
): { readonly id: typeof WORK_VERSION_HISTORY_TAB_ACTION; readonly label: string } | null {
  if (mode !== "work" || !input.threadRef) return null;
  if (input.surface.kind !== "file" || input.surface.attachment !== undefined) return null;
  return {
    id: WORK_VERSION_HISTORY_TAB_ACTION,
    label: currentWorkCoworkCopy()("work.cowork.w2b.history.menuItem"),
  };
}

/** Opens the Version history drawer for the tab's file (the panel shows it once the tab is active). */
export function openWorkFileVersionHistory(
  threadRef: ScopedThreadRef | null | undefined,
  surface: RightPanelSurface,
): void {
  if (!threadRef || surface.kind !== "file" || surface.attachment !== undefined) return;
  openWorkVersionHistory(threadRef, surface.relativePath);
}
