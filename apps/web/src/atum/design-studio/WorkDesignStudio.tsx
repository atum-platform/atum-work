/**
 * Work's HTML design studio (plan 6.3 G-1 to G-7). Edit mode loads the page's signed URL with the
 * `file-edit` intent; frame messages count only from the shown frame, in edit mode, for the held
 * revision, and every accepted edit is a hash-bound ArtifactFileSync write through the adapter.
 */
import type {
  AssetResource,
  EnvironmentId,
  ScopedThreadRef,
  WorkPanelHighlightTarget,
  WorkUserEditSummary,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { InfoIcon, Redo2Icon, Undo2Icon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import {
  ArtifactFileSync,
  bytesToBase64,
  type ArtifactFileSyncState,
  type ArtifactWriteOutcome,
  type ArtifactWriteRequest,
} from "~/components/files/artifactFileSync";
import { BrowserDocumentFrame } from "~/components/files/BrowserDocumentFrame";
import { isMacPlatform } from "~/lib/utils";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";

import { WorkConflictResolver } from "../WorkConflictResolver";
import { shortcutChord, useWorkCoworkW3Copy } from "../workCoworkW3Copy";
import { getWorkEditorMountKey, queueWorkUserEdits, useWorkFileViewStore } from "../workPanel";
import { attachWorkEditor } from "../workPanelTransport";
import {
  openWorkVersionHistory,
  registerWorkEditorReload,
  reportWorkEditorReloaded,
} from "../workVersionHistory";
import { displayFileName } from "../workVersionHistory.logic";
import {
  applyDesignPatch,
  DESIGN_TARGET_ID,
  designDeckSlides,
  designJournalSummaries,
  designSelectionLabel,
  designUsesLinkedAssets,
  parseDesignSource,
  stampDesignDocument,
  validateDesignPatch,
} from "./designEdit.logic";
import {
  DesignInspector,
  type DesignInspectorPatch,
  type DesignSelectedTarget,
} from "./DesignInspector";
import { readManualEditOuterHtml } from "./vendor/open-design/source-patches";
import { useWorkDesignTransport, workDesignEditSrc } from "./workDesignTransport";

export interface WorkDesignStudioProps {
  readonly environmentId: EnvironmentId;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly resource: AssetResource;
  readonly cwd: string;
  readonly relativePath: string;
  /** Moves when the file changes on disk, including after our own saves. */
  readonly revision: string | null;
  readonly refreshRevision?: number | undefined;
  /** The preview frame's signed URL (with its revision), the base of the edit rendering. */
  readonly previewSrc: string | null;
  readonly documentKey: string;
  readonly title: string;
  readonly highlight?: WorkPanelHighlightTarget | undefined;
  readonly navigationRequestId?: number | undefined;
  /** Upstream's page preview, shown as it is in preview mode. */
  readonly fallback: ReactNode;
}

interface LoadedRevision {
  readonly sha256: string;
  readonly bytes: Uint8Array;
  readonly text: string;
  readonly editSrc: string;
}

interface HistoryEntry {
  readonly before: Uint8Array;
  readonly beforeSha256: string;
  readonly after: Uint8Array;
  readonly afterSha256: string;
  readonly summaries: ReadonlyArray<WorkUserEditSummary>;
}

interface PendingEdit {
  readonly bytes: Uint8Array;
  readonly summaries: ReadonlyArray<WorkUserEditSummary>;
  readonly historyIndex?: number;
}

// As in the Docs studio, reopening waits for the previous mount's save before reading disk.
type DesignDraft = Pick<PendingEdit, "bytes" | "summaries"> & { readonly baseSha256: string };
const closingFiles = new Map<string, Promise<DesignDraft | null>>();

type Notice = "runtime" | "refused" | "replaced" | null;

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const SELECTION_OUTER_HTML_MAX = 64 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedText(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function isStaleWrite(error: unknown): boolean {
  return isRecord(error) && error.failure === "stale_file";
}

/** The text summaries of an undo or redo read the other way round. */
function reversed(summaries: ReadonlyArray<WorkUserEditSummary>): WorkUserEditSummary[] {
  return summaries.map((summary) => {
    if (summary.kind !== "text") return summary;
    const split = summary.diff.indexOf("\n+ ");
    return {
      ...summary,
      diff: `- ${summary.diff.slice(split + 3)}\n+ ${summary.diff.slice(2, split)}`,
    };
  });
}

/** Bounds what the frame said about a selection; the frame is never trusted for more. */
function readSelectedTarget(value: unknown, source: string): DesignSelectedTarget | null {
  if (!isRecord(value) || typeof value.id !== "string" || !DESIGN_TARGET_ID.test(value.id)) {
    return null;
  }
  const kind = value.kind;
  const fields = isRecord(value.fields) ? value.fields : {};
  const styles: Record<string, string> = {};
  if (isRecord(value.styles)) {
    for (const [name, style] of Object.entries(value.styles)) {
      if (typeof style === "string" && style.length <= 256) styles[name] = style;
    }
  }
  const document = parseDesignSource(source);
  let element: Element | undefined = document.body;
  for (const part of value.id.split("-").slice(1)) {
    element = element?.children[Number(part)];
  }
  const outerHtml = element?.outerHTML ?? value.outerHtml;
  stampDesignDocument(document);
  const stamped = `<!doctype html>\n${document.documentElement.outerHTML}`;
  return {
    id: value.id,
    kind: kind === "link" || kind === "image" || kind === "text" ? kind : "container",
    label: boundedText(value.label, 42) || value.id,
    tagName: boundedText(value.tagName, 32).toLowerCase() || "element",
    outerHtml: boundedText(outerHtml, SELECTION_OUTER_HTML_MAX),
    fields: {
      ...(typeof fields.text === "string" ? { text: fields.text.slice(0, 10_000) } : {}),
      ...(typeof fields.href === "string" ? { href: fields.href.slice(0, 2048) } : {}),
      ...(typeof fields.src === "string" ? { src: fields.src.slice(0, 1024) } : {}),
      ...(typeof fields.alt === "string" ? { alt: fields.alt.slice(0, 512) } : {}),
    },
    styles,
    static: readManualEditOuterHtml(stamped, value.id) !== "",
  };
}

export default function WorkDesignStudio(props: WorkDesignStudioProps) {
  const copy = useWorkCoworkW3Copy();
  const transport = useWorkDesignTransport();
  const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const latest = useRef({ props, transport, writeFile });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Publishes this render's props and commands to the long-lived file sync ports.
  useEffect(() => {
    latest.current = { props, transport, writeFile };
  });

  const previewSrc = props.previewSrc;
  const [draftKey] = useState(() =>
    props.threadRef
      ? getWorkEditorMountKey(props.threadRef, props.relativePath)
      : JSON.stringify([props.environmentId, props.cwd, props.relativePath]),
  );
  const draftRef = useRef<DesignDraft | null>(null);
  const revisionKey = `${props.revision ?? ""}:${props.refreshRevision ?? 0}`;
  const [mode, setMode] = useState<"preview" | "edit">("preview");
  const modeRef = useRef(mode);
  const [loaded, setLoaded] = useState<LoadedRevision | null>(null);
  const loadedRef = useRef<LoadedRevision | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [selection, setSelection] = useState<DesignSelectedTarget | null>(null);
  const selectionRef = useRef<DesignSelectedTarget | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  // The last edit request's fate, for the panel and its tests: saved, unchanged, refused, dropped.
  const [outcome, setOutcome] = useState({ kind: "", seq: 0 });
  const recordOutcome = (kind: "saved" | "unchanged" | "refused" | "runtime" | "dropped") =>
    setOutcome((current) => ({ kind, seq: current.seq + 1 }));
  const [saving, setSaving] = useState(false);
  const [syncState, setSyncState] = useState<ArtifactFileSyncState>({
    conflict: false,
    saveFailed: false,
  });
  const [history, setHistory] = useState<{
    readonly entries: ReadonlyArray<HistoryEntry>;
    readonly index: number;
  }>({ entries: [], index: 0 });
  const historyRef = useRef(history);
  const syncRef = useRef<ArtifactFileSync | null>(null);
  const pendingRef = useRef<PendingEdit | null>(null);
  const busyRef = useRef(false);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const mismatchRef = useRef<string | null>(null);
  const reselectRef = useRef<string | null>(null);

  const setModeBoth = (next: "preview" | "edit") => {
    modeRef.current = next;
    setMode(next);
  };
  const setHistoryBoth = (next: typeof history) => {
    historyRef.current = next;
    setHistory(next);
  };
  const updateView = (
    patch: Parameters<ReturnType<typeof useWorkFileViewStore.getState>["updateFileView"]>[2],
  ) => {
    const current = latest.current.props;
    if (current.threadRef === undefined) return;
    useWorkFileViewStore.getState().updateFileView(current.threadRef, current.relativePath, patch);
  };
  const reloadFrame = () => {
    setLoadFailed(false);
    setReloadKey((key) => key + 1);
  };

  /** The page's bytes and edit grant for the preview URL the panel holds now. */
  const fetchRevision = async (): Promise<LoadedRevision> => {
    const current = latest.current.props;
    if (current.previewSrc === null) throw new Error("The page is unavailable.");
    const grant = await latest.current.transport.editGrant({
      environmentId: current.environmentId,
      src: current.previewSrc,
    });
    return {
      sha256: grant.sourceSha256,
      bytes: grant.bytes,
      text: decoder.decode(grant.bytes),
      editSrc: workDesignEditSrc(current.previewSrc, grant.grant),
    };
  };

  const adoptRevision = (revision: LoadedRevision) => {
    loadedRef.current = revision;
    setLoaded(revision);
    updateView({ baseSha256: revision.sha256 });
  };

  const write = async (request: ArtifactWriteRequest): Promise<ArtifactWriteOutcome> => {
    const { writeFile: run, props: current } = latest.current;
    setSaving(true);
    const journal = pendingRef.current?.summaries ?? [];
    let outcome: ArtifactWriteOutcome;
    try {
      const result = await run({
        environmentId: current.environmentId,
        input: {
          cwd: current.cwd,
          relativePath: current.relativePath,
          contents: bytesToBase64(request.bytes),
          encoding: "base64",
          expectedSha256: request.baseSha256,
          requestId: request.requestId,
          ...(current.threadRef === undefined ? {} : { threadId: current.threadRef.threadId }),
        },
      });
      if (result._tag === "Success") {
        outcome =
          result.value.alreadyCommitted && result.value.resultSha256 !== undefined
            ? {
                status: "already_committed",
                resultSha256: result.value.resultSha256,
                currentSha256: result.value.currentSha256 ?? null,
              }
            : {
                status: "saved",
                ...(result.value.resultSha256 === undefined
                  ? {}
                  : { resultSha256: result.value.resultSha256 }),
              };
      } else if (isAtomCommandInterrupted(result)) {
        outcome = { status: "failed" };
      } else {
        outcome = isStaleWrite(squashAtomCommandFailure(result))
          ? { status: "stale" }
          : { status: "failed" };
      }
    } catch {
      outcome = { status: "failed" };
    } finally {
      setSaving(false);
    }
    const ref = current.threadRef;
    if (outcome.status === "saved" || outcome.status === "already_committed") {
      if (ref !== undefined && journal.length > 0) {
        queueWorkUserEdits(
          ref,
          journal.map((summary) => ({ path: current.relativePath, summary })),
        );
      }
    }
    return outcome;
  };

  const readDisk = async (): Promise<Uint8Array> => {
    const revision = await fetchRevision();
    return revision.bytes;
  };

  const select = (target: DesignSelectedTarget | null) => {
    reselectRef.current = null;
    selectionRef.current = target;
    setSelection(target);
    updateView({ selection: target === null ? "" : designSelectionLabel(target) });
  };

  // Retry, Keep mine and broker flushes can finish the write after the initial flush returned.
  const finishSave = (sha256: string) => {
    const pending = pendingRef.current;
    const revision = loadedRef.current;
    if (pending === null || revision === null) return;
    pendingRef.current = null;
    const { bytes, summaries, historyIndex } = pending;
    const { entries, index } = historyRef.current;
    if (historyIndex === undefined) {
      const entry = {
        before: revision.bytes,
        beforeSha256: revision.sha256,
        after: bytes,
        afterSha256: sha256,
        summaries,
      };
      setHistoryBoth({ entries: [...entries.slice(0, index), entry], index: index + 1 });
    } else {
      setHistoryBoth({ entries, index: historyIndex });
    }
    reselectRef.current = selectionRef.current?.id ?? null;
    selectionRef.current = null;
    setSelection(null);
    adoptRevision({ ...revision, sha256, bytes, text: decoder.decode(bytes) });
    setNotice(null);
    reloadFrame();
    recordOutcome("saved");
  };

  /** A fetched revision: adopted, or handed to the controller when somebody else changed it. */
  const onRevisionFetched = useEffectEvent(
    async (revision: LoadedRevision, cancelled: () => boolean) => {
      const sync = syncRef.current;
      if (sync !== null && revision.sha256 !== sync.baseSha256) {
        await sync.diskChanged();
        if (cancelled() || sync.baseSha256 !== revision.sha256) return;
      }
      adoptRevision(revision);
    },
  );
  const fetchRevisionEvent = useEffectEvent(fetchRevision);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads the page's bytes and edit grant when edit mode opens, the panel re-mints the preview URL, or the frame must reload.
  useEffect(() => {
    if (mode !== "edit" || previewSrc === null) return;
    let cancelled = false;
    void Promise.resolve(closingFiles.get(draftKey))
      .then(async (draft) => {
        if (cancelled) return;
        const revision = await fetchRevisionEvent();
        if (cancelled) return;
        if (loadedRef.current === null) draftRef.current = draft ?? null;
        await onRevisionFetched(revision, () => cancelled);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the revision and reload key are re-fetch triggers.
  }, [mode, previewSrc, revisionKey, reloadKey, draftKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Owns the file sync controller and broker registration once the first revision is loaded.
  useEffect(() => {
    if (loaded === null || syncRef.current !== null) return;
    const draft = draftRef.current;
    draftRef.current = null;
    let registration: ReturnType<typeof attachWorkEditor> | undefined;
    let diskBytes: Uint8Array | null = null;
    const sync = new ArtifactFileSync(
      {
        serialize: async () => pendingRef.current?.bytes ?? null,
        load: (bytes) => {
          if (syncRef.current !== sync) return;
          pendingRef.current = null;
          diskBytes = bytes;
          select(null);
          // An outside replacement is not one of the person's steps.
          setHistoryBoth({ entries: [], index: 0 });
        },
        write,
        readDisk,
        onStateChange: (next) => {
          if (syncRef.current !== sync) return;
          if (!sync.dirty) finishSave(sync.baseSha256);
          setSyncState(next);
          updateView({ dirty: sync.dirty, baseSha256: sync.baseSha256 });
          registration?.refresh();
        },
        onAdopt: (event) => {
          if (syncRef.current !== sync || diskBytes === null) return;
          const bytes = diskBytes;
          diskBytes = null;
          adoptRevision({
            sha256: event.sha256,
            bytes,
            text: decoder.decode(bytes),
            editSrc: loadedRef.current?.editSrc ?? "",
          });
          reloadFrame();
          const current = latest.current.props;
          if (event.cause !== "disk") return;
          setNotice("replaced");
          if (current.threadRef !== undefined) {
            reportWorkEditorReloaded(current.threadRef, current.relativePath, event);
          }
        },
      },
      draft?.baseSha256 ?? loaded.sha256,
    );
    syncRef.current = sync;
    if (draft) {
      closingFiles.delete(draftKey);
      pendingRef.current = draft;
      sync.resumeDraft([]);
      if (draft.baseSha256 !== loaded.sha256) void sync.diskChanged();
      else void sync.flush();
    }
    updateView({ dirty: sync.dirty, selection: "" });
    const current = latest.current.props;
    let unregisterReload: (() => void) | null = null;
    if (current.threadRef !== undefined) {
      registration = attachWorkEditor(current.threadRef, current.relativePath, {
        get dirty() {
          return sync.dirty;
        },
        get editorInstanceId() {
          return sync.editorInstanceId;
        },
        flush: () => sync.flush(),
        lookupLiveRequest: (requestId: string) => sync.lookupLiveRequest(requestId),
      });
      unregisterReload = registerWorkEditorReload(current.threadRef, current.relativePath, sync);
    }
    return () => {
      unregisterReload?.();
      registration?.dispose();
      syncRef.current = null;
      if (!sync.dirty) {
        sync.dispose();
        return;
      }
      const closing = sync
        .flushForClose()
        .then((result): DesignDraft | null => {
          const pending = pendingRef.current;
          if (result.status === "clean" || pending === null) return null;
          return {
            bytes: pending.bytes,
            summaries: pending.summaries,
            baseSha256: sync.baseSha256,
          };
        })
        .finally(() => sync.dispose());
      closingFiles.set(draftKey, closing);
      void closing.then((remaining) => {
        if (!remaining && closingFiles.get(draftKey) === closing) {
          closingFiles.delete(draftKey);
          updateView({ dirty: false, baseSha256: sync.baseSha256 });
        }
      });
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- created once per mount; ports read the latest props through refs.
  }, [loaded === null]);

  const commitBytes = async (edit: PendingEdit) => {
    const sync = syncRef.current;
    const revision = loadedRef.current;
    if (sync === null || revision === null || sync.hasConflict || sync.dirty) return;
    if (sync.baseSha256 !== revision.sha256) return;
    pendingRef.current = edit;
    sync.edited();
    updateView({ dirty: true });
    const result = await sync.flush();
    if (result.status !== "clean") recordOutcome("refused");
  };

  /**
   * G-5: the person is working in this studio right now. A frame edit needs the frame itself to
   * hold focus; an inspector edit comes from this studio's own controls in a focused window.
   */
  const studioFocused = (origin: "frame" | "inspector") => {
    if (typeof document === "undefined" || !document.hasFocus()) return false;
    if (origin === "frame") {
      return frameRef.current !== null && document.activeElement === frameRef.current;
    }
    return rootRef.current?.isConnected === true;
  };

  /** One allow-listed patch, from the frame or the inspector, through the adapter. */
  const requestPatch = async (raw: unknown, origin: "frame" | "inspector"): Promise<void> => {
    const revision = loadedRef.current;
    const pageUrl = latest.current.props.previewSrc;
    if (modeRef.current !== "edit" || revision === null || pageUrl === null) return;
    if (!studioFocused(origin) || busyRef.current || pendingRef.current !== null) return;
    const base = URL.canParse(pageUrl) ? pageUrl : new URL(pageUrl, window.location.href).href;
    const validated = validateDesignPatch(raw, base);
    if (!validated.ok) {
      recordOutcome("refused");
      setNotice("refused");
      reloadFrame();
      return;
    }
    const result = applyDesignPatch(revision.text, validated.patch);
    if (!result.ok) {
      recordOutcome(result.reason === "runtime" ? "runtime" : "refused");
      setNotice(result.reason === "runtime" ? "runtime" : "refused");
      reloadFrame();
      return;
    }
    // A no-op edit changes no byte on disk.
    if (!result.changed) {
      recordOutcome("unchanged");
      return;
    }
    const patch = validated.patch;
    const target = "id" in patch ? patch.id : "";
    const summaries = designJournalSummaries({
      path: latest.current.props.relativePath,
      patch,
      target:
        selectionRef.current?.id === target ? `${selectionRef.current.label} (${target})` : target,
      before: result.before,
    });
    const next = new TextEncoder().encode(result.source);
    busyRef.current = true;
    try {
      await commitBytes({ bytes: next, summaries });
    } finally {
      busyRef.current = false;
    }
  };

  const step = async (direction: "undo" | "redo") => {
    const { entries, index } = historyRef.current;
    const entry = direction === "undo" ? entries[index - 1] : entries[index];
    const revision = loadedRef.current;
    if (entry === undefined || revision === null || busyRef.current) return;
    const expected = direction === "undo" ? entry.afterSha256 : entry.beforeSha256;
    if (revision.sha256 !== expected) return;
    busyRef.current = true;
    try {
      await commitBytes({
        bytes: direction === "undo" ? entry.before : entry.after,
        summaries: direction === "undo" ? reversed(entry.summaries) : entry.summaries,
        historyIndex: direction === "undo" ? index - 1 : index + 1,
      });
    } finally {
      busyRef.current = false;
    }
  };

  const postToFrame = (message: unknown) => {
    frameRef.current?.contentWindow?.postMessage(message, "*");
  };

  /** G-5: the only door from the frame. */
  const onFrameMessage = (event: MessageEvent, shownFrame: HTMLIFrameElement | null) => {
    const data: unknown = event.data;
    if (!isRecord(data) || typeof data.type !== "string" || !data.type.startsWith("od-edit-")) {
      return;
    }
    // Preview mode ignores edit messages entirely: a page script there can forge them.
    if (modeRef.current !== "edit") return;
    if (shownFrame === null || event.source !== shownFrame.contentWindow) return;
    frameRef.current = shownFrame;
    const revision = loadedRef.current;
    if (revision === null) return;
    if (data.sourceSha256 !== revision.sha256 || syncRef.current?.baseSha256 !== revision.sha256) {
      // Another revision is on screen: drop the message and show the one this studio holds.
      select(null);
      const seen = typeof data.sourceSha256 === "string" ? data.sourceSha256 : "";
      recordOutcome("dropped");
      if (mismatchRef.current !== seen) {
        mismatchRef.current = seen;
        reloadFrame();
      }
      return;
    }
    mismatchRef.current = null;
    switch (data.type) {
      case "od-edit-targets": {
        const id = reselectRef.current;
        if (id !== null && Array.isArray(data.targets)) {
          const target: unknown = data.targets.find(
            (item: unknown) => isRecord(item) && item.id === id,
          );
          select(readSelectedTarget(target, revision.text));
        }
        const selected = selectionRef.current;
        if (selected !== null) postToFrame({ type: "od-edit-selected-target", id: selected.id });
        return;
      }
      case "od-edit-select":
        select(readSelectedTarget(data.target, revision.text));
        return;
      case "od-edit-background":
        select(null);
        return;
      case "od-edit-text-commit":
        void requestPatch({ id: data.id, kind: "set-text", value: data.value }, "frame");
        return;
      case "od-edit-drag-commit":
        void requestPatch(
          {
            id: data.id,
            kind: "set-style",
            styles: {
              transform: data.transform,
              ...(typeof data.display === "string" ? { display: data.display } : {}),
            },
          },
          "frame",
        );
        return;
      default:
        return;
    }
  };

  const onInspectorPatch = (patch: DesignInspectorPatch) => {
    const target = selectionRef.current;
    if (target === null || target !== selection) return;
    void requestPatch({ ...patch, id: target.id }, "inspector");
  };

  const reveal = (id: string) => {
    postToFrame({ type: "atum-design-reveal", id });
    postToFrame({ type: "od-edit-selected-target", id });
  };

  const revealEvent = useEffectEvent(reveal);
  const highlightId =
    props.highlight?.kind === "htmlElement" ? props.highlight.elementId : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- An assistant highlight of an HTML element scrolls to and selects it in the edit frame.
  useEffect(() => {
    if (mode !== "edit" || highlightId === undefined || !DESIGN_TARGET_ID.test(highlightId)) return;
    revealEvent(highlightId);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new navigation request repeats the same highlight.
  }, [mode, highlightId, props.navigationRequestId]);

  const fileName = displayFileName(props.relativePath);
  const chord = (key: string) =>
    shortcutChord(key, isMacPlatform(globalThis.navigator?.platform ?? "") ? "MacIntel" : "Win32");
  const slides = loaded === null ? [] : designDeckSlides(loaded.text);
  const linkedAssets = loaded !== null && designUsesLinkedAssets(loaded.text);
  const editBlocked = saving || syncState.conflict || syncState.saveFailed || loadFailed;
  const status = syncState.saveFailed
    ? "failed"
    : saving
      ? "saving"
      : history.entries.length > 0
        ? "saved"
        : null;

  return (
    <div
      ref={rootRef}
      className="flex min-h-0 flex-1 flex-col"
      data-work-design-studio=""
      data-work-design-mode={mode}
      data-work-design-outcome={outcome.kind}
      data-work-design-outcome-seq={outcome.seq}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/60 px-3 py-1.5">
        <div
          role="group"
          aria-label={copy("work.cowork.w3.design.modeToggleLabel")}
          className="flex gap-0.5 rounded-lg bg-input/40 p-0.5"
        >
          {(["preview", "edit"] as const).map((entry) => (
            <Tooltip key={entry}>
              <TooltipTrigger
                render={
                  <Button
                    size="compact"
                    variant={mode === entry ? "outline" : "ghost"}
                    aria-pressed={mode === entry}
                    aria-description={copy(
                      entry === "edit"
                        ? "work.cowork.w3.design.modeEditHint"
                        : "work.cowork.w3.design.modePreviewHint",
                    )}
                    data-work-design-mode-button={entry}
                    onClick={() => {
                      setModeBoth(entry);
                      if (entry === "preview") select(null);
                    }}
                  />
                }
              >
                {copy(
                  entry === "edit"
                    ? "work.cowork.w3.design.modeEdit"
                    : "work.cowork.w3.design.modePreview",
                )}
              </TooltipTrigger>
              <TooltipPopup>
                {copy(
                  entry === "edit"
                    ? "work.cowork.w3.design.modeEditHint"
                    : "work.cowork.w3.design.modePreviewHint",
                )}
              </TooltipPopup>
            </Tooltip>
          ))}
        </div>
        {mode === "edit" ? (
          <>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={copy("work.cowork.w3.common.shortcutUndoLive", chord("Z"))}
              disabled={history.index === 0 || editBlocked}
              data-work-design-undo=""
              onClick={() => void step("undo")}
            >
              <Undo2Icon />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={copy("work.cowork.w3.common.shortcutRedoLive", chord("⇧Z"))}
              disabled={history.index >= history.entries.length || editBlocked}
              data-work-design-redo=""
              onClick={() => void step("redo")}
            >
              <Redo2Icon />
            </Button>
          </>
        ) : null}
        <span
          className="ms-auto text-xs text-muted-foreground"
          data-work-design-status={status ?? ""}
        >
          {status === "failed" ? (
            <span className="flex items-center gap-2">
              {copy("work.cowork.w3.common.statusSaveFailed")}
              <Button
                size="compact"
                variant="outline"
                onClick={() => void syncRef.current?.flush()}
              >
                {copy("work.cowork.w3.common.retrySaveAction")}
              </Button>
            </span>
          ) : status === "saving" ? (
            copy("work.cowork.w3.common.statusSaving")
          ) : status === "saved" ? (
            copy("work.cowork.w3.common.statusSaved")
          ) : null}
        </span>
      </div>
      {notice !== null && mode === "edit" ? (
        <div
          role="status"
          className="flex shrink-0 items-start gap-2 border-b border-border/60 bg-muted/40 px-3 py-2 text-xs"
          data-work-design-notice={notice}
        >
          <InfoIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            {notice === "runtime" ? (
              <>
                <span className="font-medium">
                  {copy("work.cowork.w3.design.runtimeElementTitle")}
                </span>
                <span className="text-muted-foreground">
                  {copy("work.cowork.w3.design.runtimeElementBody")}
                </span>
              </>
            ) : notice === "replaced" ? (
              <span>{copy("work.cowork.w3.design.assistantUpdatedBanner")}</span>
            ) : (
              <span>{copy("work.cowork.w3.design.editNotAllowedError")}</span>
            )}
          </div>
          {notice === "replaced" && props.threadRef !== undefined ? (
            <Button
              size="compact"
              variant="outline"
              onClick={() =>
                props.threadRef && openWorkVersionHistory(props.threadRef, props.relativePath)
              }
            >
              {copy("work.cowork.w3.common.restorePreviousVersionAction")}
            </Button>
          ) : null}
          <Button size="compact" variant="ghost" onClick={() => setNotice(null)}>
            {copy("work.cowork.w3.common.dismissAction")}
          </Button>
        </div>
      ) : null}
      {mode === "edit" && linkedAssets ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <p
                className="shrink-0 border-b border-border/60 px-3 py-1.5 text-xs text-muted-foreground"
                aria-description={copy("work.cowork.w3.design.linkedAssetsNoticeBody")}
                data-work-design-linked-assets=""
              />
            }
          >
            <span className="font-medium">
              {copy("work.cowork.w3.design.linkedAssetsNoticeTitle")}
            </span>
            {" · "}
            {copy("work.cowork.w3.design.linkedAssetsNoticeShort")}
          </TooltipTrigger>
          <TooltipPopup>{copy("work.cowork.w3.design.linkedAssetsNoticeBody")}</TooltipPopup>
        </Tooltip>
      ) : null}
      {syncState.conflict ? (
        <WorkConflictResolver
          relativePath={props.relativePath}
          fileName={fileName}
          byAssistant={false}
          editor={{
            conflictDisk: () => syncRef.current?.conflictDisk ?? null,
            keepMine: () =>
              syncRef.current?.keepMine() ?? Promise.resolve({ status: "failed" as const }),
            reloadFromDisk: () => syncRef.current?.reloadFromDisk() ?? Promise.resolve(),
            serialize: async () => pendingRef.current?.bytes ?? null,
          }}
        />
      ) : null}
      <div className="flex min-h-0 flex-1">
        {mode === "edit" && slides.length > 1 ? (
          <nav
            aria-label={copy("work.cowork.w3.slides.slideRailAriaLabel")}
            className="flex w-16 shrink-0 flex-col gap-1 overflow-y-auto border-e border-border/60 p-1.5"
            data-work-design-slide-rail=""
          >
            {slides.map((id, index) => (
              <Button
                key={id}
                size="compact"
                variant="ghost"
                aria-label={copy(
                  "work.cowork.w3.slides.slideThumbnailAriaLabel",
                  index + 1,
                  slides.length,
                )}
                onClick={() => reveal(id)}
              >
                {index + 1}
              </Button>
            ))}
          </nav>
        ) : null}
        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col"
          inert={mode === "edit" && !loadFailed && editBlocked}
        >
          {mode === "preview" ? (
            props.fallback
          ) : loadFailed ? (
            <div role="alert" className="flex flex-col items-center gap-2 p-6 text-center text-sm">
              <span className="font-medium">{copy("work.cowork.w3.common.editorErrorTitle")}</span>
              <span className="text-muted-foreground">
                {copy("work.cowork.w3.common.editorErrorBody")}
              </span>
              <Button size="compact" variant="outline" onClick={reloadFrame}>
                {copy("work.cowork.w3.common.retryAction")}
              </Button>
            </div>
          ) : loaded === null ? (
            <div
              role="status"
              className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground"
            >
              <Spinner size="sm" />
              {copy("work.cowork.w3.common.loadingEditor")}
            </div>
          ) : (
            <BrowserDocumentFrame
              key={`${loaded.sha256}:${reloadKey}`}
              src={loaded.editSrc}
              documentKey={`${props.documentKey}:edit:${loaded.sha256}:${reloadKey}`}
              title={props.title}
              pdf={false}
              threadRef={props.threadRef}
              onShownFrameMessage={onFrameMessage}
            />
          )}
        </div>
        {mode === "edit" && loaded !== null ? (
          <DesignInspector
            key={selection?.id}
            copy={copy}
            target={selection}
            disabled={editBlocked}
            onPatch={onInspectorPatch}
          />
        ) : null}
      </div>
    </div>
  );
}
