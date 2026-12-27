/**
 * Work file panel notices above an open file: the live-edit hold notice, the post-replacement
 * banner ("Restore previous version", never Undo) and the Version history drawer. Work mode only;
 * mounted through the `workFileNotices` seam. Copy is the locked 5-locale table.
 */
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { ClockIcon, InfoIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { Button } from "~/components/ui/button";
import { Sheet, SheetDescription, SheetPopup, SheetTitle } from "~/components/ui/sheet";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";

import { useWorkCoworkCopy, useWorkCoworkLocale, type WorkCoworkCopy } from "./workCoworkW2bCopy";
import { startVisibilityGatedHoldPoll } from "./workFileNotices.logic";
import {
  closeWorkVersionHistory,
  consumeOwnWorkWrite,
  getWorkEditorReload,
  openWorkVersionHistory,
  restoreWorkHistoryEntry,
  selectWorkFileNotice,
  setWorkFileReplaced,
  useWorkFileNoticeStore,
  useWorkHistoryTransport,
  workFileNoticeKey,
  type WorkHistoryListing,
  type WorkHistoryTarget,
} from "./workVersionHistory";
import {
  describeHistoryEntries,
  displayFileName,
  formatHistoryTime,
  replacementKind,
  WORK_HISTORY_RETAINED_VERSIONS,
  WORK_HISTORY_SOURCE_COPY,
  type WorkHistoryRow,
} from "./workVersionHistory.logic";

export interface WorkFileNoticesProps {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string;
  readonly relativePath: string;
  /** Moves with workspace changes; the listing refreshes when it does. */
  readonly changeKey: string | null;
  /** An editor owns this file: it reports reloads itself, and its own saves are not replacements. */
  readonly editorBacked: boolean;
  readonly onRestored?: () => void;
}

const HOLD_POLL_MS = 10_000;
const REFRESH_DEBOUNCE_MS = 250;

type ListState =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly listing: WorkHistoryListing };

type RestoreState =
  | { readonly status: "idle" }
  | { readonly status: "confirm"; readonly row: WorkHistoryRow; readonly base: string | null }
  | { readonly status: "restoring"; readonly row: WorkHistoryRow }
  | { readonly status: "done"; readonly row: WorkHistoryRow }
  | {
      readonly status: "error";
      readonly row: WorkHistoryRow;
      readonly stale: boolean;
      readonly base: string | null;
      readonly requestId: string;
    };

export function WorkFileNotices(props: WorkFileNoticesProps) {
  const copy = useWorkCoworkCopy();
  const locale = useWorkCoworkLocale();
  const transport = useWorkHistoryTransport();
  const { threadRef, relativePath } = props;
  const fileName = displayFileName(relativePath);
  const noticeKey = workFileNoticeKey(threadRef, relativePath);
  const notice = useWorkFileNoticeStore(
    useShallow((state) => selectWorkFileNotice(state.byFileKey, noticeKey)),
  );
  const target: WorkHistoryTarget = {
    environmentId: props.environmentId,
    threadId: threadRef.threadId,
    cwd: props.cwd,
    relativePath,
  };
  const [list, setList] = useState<ListState>({ status: "loading" });
  const [checking, setChecking] = useState(false);
  const [restore, setRestore] = useState<RestoreState>({ status: "idle" });
  const [bannerRestoring, setBannerRestoring] = useState(false);
  const latest = useRef({ target, transport, copy, fileName, editorBacked: props.editorBacked });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Publishes this render's values to the long-lived listing refresh.
  useEffect(() => {
    latest.current = { target, transport, copy, fileName, editorBacked: props.editorBacked };
  });
  const known = useRef<{
    readonly sha256: string | null;
    readonly held: WorkHistoryListing["held"];
  } | null>(null);
  const pendingReload = useRef<{ readonly previousSha256: string } | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Invalidate outstanding requests when the active file unmounts.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
    };
  }, []);

  const refresh = async (): Promise<WorkHistoryListing | null> => {
    const run = ++generation.current;
    const current = latest.current;
    const listing = await current.transport.list(current.target).catch(() => null);
    if (run !== generation.current) return listing;
    if (listing === null) {
      setList((previous) => (previous.status === "ready" ? previous : { status: "error" }));
      return null;
    }
    const previous = known.current;
    known.current = { sha256: listing.currentSha256, held: listing.held };
    setList({ status: "ready", listing });
    const changedOnDisk =
      previous !== null &&
      previous.sha256 !== listing.currentSha256 &&
      (!current.editorBacked || !getWorkEditorReload(threadRef, relativePath)) &&
      !consumeOwnWorkWrite(threadRef, relativePath, listing.currentSha256);
    const reloaded = pendingReload.current;
    if (changedOnDisk || reloaded !== null) {
      pendingReload.current = null;
      const previousSha256 = reloaded?.previousSha256 ?? previous?.sha256 ?? null;
      setWorkFileReplaced(threadRef, relativePath, {
        kind: replacementKind(previousSha256, listing.currentSha256, listing.entries),
        previousSha256,
        currentSha256: listing.currentSha256,
      });
    }
    if (previous?.held && listing.held === null) {
      const outcome = previous.held.reconciliationOutcome;
      const key =
        outcome === "applied"
          ? "work.cowork.w2b.reconcile.resolvedAppliedToast"
          : outcome === "not_applied"
            ? "work.cowork.w2b.reconcile.resolvedClearToast"
            : null;
      if (key !== null) {
        toastManager.add({ type: "success", title: current.copy(key, current.fileName) });
      }
    }
    return listing;
  };

  const refreshFromEffect = useEffectEvent((reloaded?: { readonly previousSha256: string }) => {
    if (reloaded !== undefined) pendingReload.current = reloaded;
    void refresh();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Re-lists the file's history when the workspace changes, debounced across bursts of writes.
  useEffect(() => {
    // Opening the drawer lists right away; bursts of workspace writes settle first.
    const delay = known.current === null || notice.historyOpen ? 0 : REFRESH_DEBOUNCE_MS;
    const timer = setTimeout(() => refreshFromEffect(), delay);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A workspace change is the trigger; the listing itself is read through refresh.
  }, [props.changeKey, notice.historyOpen]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- An open editor reloaded somebody else's bytes; the listing decides which banner to show.
  useEffect(() => {
    if (notice.reloaded === null) return;
    refreshFromEffect({ previousSha256: notice.reloaded.previousSha256 });
  }, [notice.reloaded]);

  const held = list.status === "ready" ? list.listing.held : null;
  // A lost acknowledgement need not change disk. Check the broker even on an idle tab.
  const pollHold = useEffectEvent(async () => {
    if (held || !known.current) return refresh();
    const run = generation.current;
    const status = await transport.list({ ...target, holdOnly: true }).catch(() => null);
    if (mounted.current && generation.current === run && status?.held) return refresh();
    return null;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The active file owns one visibility-gated broker status timer.
  useEffect(() => {
    return startVisibilityGatedHoldPoll(
      { poll: () => void pollHold(), intervalMs: HOLD_POLL_MS },
      {
        isHidden: () => typeof document !== "undefined" && document.hidden,
        addVisibilityListener: (listener) => {
          if (typeof document === "undefined") return () => {};
          document.addEventListener("visibilitychange", listener);
          return () => document.removeEventListener("visibilitychange", listener);
        },
        setInterval: (callback, ms) => window.setInterval(callback, ms),
        clearInterval: (handle) => window.clearInterval(handle as number),
      },
    );
  }, []);

  const listing = list.status === "ready" ? list.listing : null;
  const rows = listing === null ? [] : describeHistoryEntries(listing.entries);
  const timeOf = (row: WorkHistoryRow) => formatHistoryTime(row.at, locale);

  const runRestore = async (row: WorkHistoryRow, base: string | null, retryOf: string | null) => {
    // Keep the original confirmation's base even when the listing updates or a reply is lost.
    if (base === null) {
      setRestore({ status: "error", row, base, stale: false, requestId: retryOf ?? "" });
      return;
    }
    setRestore({ status: "restoring", row });
    const outcome = await restoreWorkHistoryEntry({
      transport,
      target,
      threadRef,
      entry: row.entry,
      baseSha256: base,
      retryOf: retryOf === null ? null : { entryId: row.entry.entryId, requestId: retryOf },
    });
    if (!mounted.current) return;
    if (outcome.status === "restored") {
      if (!getWorkEditorReload(threadRef, relativePath)) props.onRestored?.();
      setRestore({ status: "done", row });
      toastManager.add({
        type: "success",
        title: copy("work.cowork.w2b.history.restoreSuccessNamed", fileName, timeOf(row)),
      });
    } else {
      setRestore({
        status: "error",
        row,
        base,
        stale: outcome.status === "stale",
        requestId: outcome.requestId,
      });
    }
    void refresh();
  };

  // Later snapshots may be newer than the replacement. Restore only the bytes the user saw.
  const replacement = notice.replaced;
  const previousRow = rows.find((row) => row.entry.sha256 === replacement?.previousSha256);
  const restoreFromBanner = async () => {
    const row = previousRow;
    const base = replacement?.currentSha256 ?? null;
    if (!row || base === null) {
      toastManager.add({ type: "error", title: copy("work.cowork.w2b.history.restoreError") });
      return;
    }
    if (getWorkEditorReload(threadRef, relativePath)?.dirty) {
      setRestore({ status: "confirm", row, base });
      openWorkVersionHistory(threadRef, relativePath);
      return;
    }
    setBannerRestoring(true);
    const outcome = await restoreWorkHistoryEntry({
      transport,
      target,
      threadRef,
      entry: row.entry,
      baseSha256: base,
    });
    if (!mounted.current) return;
    setBannerRestoring(false);
    if (outcome.status === "restored") {
      if (!getWorkEditorReload(threadRef, relativePath)) props.onRestored?.();
      toastManager.add({
        type: "success",
        title: copy("work.cowork.w2b.history.restoreSuccess", fileName),
      });
    } else {
      setRestore({
        status: "error",
        row,
        base,
        requestId: outcome.requestId,
        stale: outcome.status === "stale",
      });
      openWorkVersionHistory(threadRef, relativePath);
      toastManager.add({
        type: "error",
        title: copy(
          outcome.status === "stale"
            ? "work.cowork.w2b.history.restoreConflictError"
            : "work.cowork.w2b.history.restoreError",
        ),
      });
    }
    void refresh();
  };

  const checkStatus = async () => {
    setChecking(true);
    await refresh();
    setChecking(false);
  };

  return (
    <>
      {held !== null ? (
        <ReconcileNotice
          copy={copy}
          fileName={fileName}
          checking={checking}
          onCheck={() => void checkStatus()}
          onViewHistory={() => openWorkVersionHistory(threadRef, relativePath)}
        />
      ) : null}
      {replacement !== null && replacement.currentSha256 === listing?.currentSha256 ? (
        <ReplacedBanner
          copy={copy}
          fileName={fileName}
          kind={replacement.kind}
          canRestore={previousRow !== undefined}
          restoring={bannerRestoring}
          onRestore={() => void restoreFromBanner()}
          onViewHistory={() => openWorkVersionHistory(threadRef, relativePath)}
          onDismiss={() => setWorkFileReplaced(threadRef, relativePath, null)}
        />
      ) : null}
      <Sheet
        open={notice.historyOpen}
        onOpenChange={(open) => {
          if (open) return;
          closeWorkVersionHistory(threadRef, relativePath);
          setRestore({ status: "idle" });
        }}
      >
        <SheetPopup showCloseButton={false} data-work-version-history="">
          <div className="flex items-start gap-3 border-b px-5 pt-5 pb-4">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <SheetTitle>{copy("work.cowork.w2b.history.drawerTitle")}</SheetTitle>
              <SheetDescription>
                {copy("work.cowork.w2b.history.drawerSubtitle", fileName)}
              </SheetDescription>
            </div>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={copy("work.cowork.w2b.history.closeAction")}
              onClick={() => closeWorkVersionHistory(threadRef, relativePath)}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
          <HistoryBody
            copy={copy}
            list={list}
            rows={rows}
            restore={restore}
            timeOf={timeOf}
            fileName={fileName}
            dirty={getWorkEditorReload(threadRef, relativePath)?.dirty === true}
            onRetryLoad={() => {
              setList({ status: "loading" });
              void refresh();
            }}
            onAsk={(row) =>
              setRestore({ status: "confirm", row, base: listing?.currentSha256 ?? null })
            }
            onCancel={() => setRestore({ status: "idle" })}
            onConfirm={(row) => {
              if (restore.status === "error" && restore.stale) {
                setRestore({ status: "confirm", row, base: listing?.currentSha256 ?? null });
              } else if (restore.status === "confirm" || restore.status === "error") {
                void runRestore(
                  row,
                  restore.base,
                  restore.status === "error" ? restore.requestId || null : null,
                );
              }
            }}
          />
          <p className="border-t px-5 py-3 text-2xs text-muted-foreground">
            {copy("work.cowork.w2b.history.retentionNote", WORK_HISTORY_RETAINED_VERSIONS)}
          </p>
        </SheetPopup>
      </Sheet>
    </>
  );
}

function ReconcileNotice(props: {
  readonly copy: WorkCoworkCopy;
  readonly fileName: string;
  readonly checking: boolean;
  readonly onCheck: () => void;
  readonly onViewHistory: () => void;
}) {
  const { copy } = props;
  return (
    <div
      role="status"
      data-work-reconcile-notice=""
      className="flex shrink-0 items-start gap-2.5 border-b bg-muted/40 px-3 py-2 text-xs"
    >
      <ClockIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="flex flex-wrap items-center gap-x-2 font-medium text-foreground">
          <span>{copy("work.cowork.w2b.reconcile.title")}</span>
          <span className="rounded-full border px-1.5 py-px text-2xs font-normal text-muted-foreground">
            {copy("work.cowork.w2b.reconcile.badge")}
          </span>
        </p>
        <p className="text-muted-foreground">
          {copy("work.cowork.w2b.reconcile.namedBody", props.fileName)}
        </p>
        {props.checking ? (
          <p className="flex items-center gap-1.5 text-muted-foreground">
            <Spinner className="size-3" />
            {copy("work.cowork.w2b.reconcile.checkingStatus")}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button size="xs" variant="outline" disabled={props.checking} onClick={props.onCheck}>
          {copy("work.cowork.w2b.reconcile.checkAgainAction")}
        </Button>
        <Button size="xs" variant="ghost" onClick={props.onViewHistory}>
          {copy("work.cowork.w2b.reconcile.viewHistoryAction")}
        </Button>
      </div>
    </div>
  );
}

function ReplacedBanner(props: {
  readonly copy: WorkCoworkCopy;
  readonly fileName: string;
  readonly kind: "assistant" | "disk";
  readonly canRestore: boolean;
  readonly restoring: boolean;
  readonly onRestore: () => void;
  readonly onViewHistory: () => void;
  readonly onDismiss: () => void;
}) {
  const { copy } = props;
  const assistant = props.kind === "assistant";
  return (
    <div
      role="status"
      data-work-replaced-banner={props.kind}
      className="flex shrink-0 items-start gap-2.5 border-b bg-muted/40 px-3 py-2 text-xs"
    >
      <InfoIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="font-medium text-foreground">
          {copy(
            assistant
              ? "work.cowork.w2b.replaced.assistantBanner"
              : "work.cowork.w2b.replaced.diskReloadedBanner",
            props.fileName,
          )}
        </p>
        <p className="text-muted-foreground">
          {copy(
            assistant
              ? "work.cowork.w2b.replaced.detailNote"
              : "work.cowork.w2b.replaced.externalDetailNote",
          )}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        {props.canRestore ? (
          <Button size="xs" variant="outline" disabled={props.restoring} onClick={props.onRestore}>
            {props.restoring ? <Spinner className="size-3" /> : null}
            {copy("work.cowork.w2b.replaced.restoreAction")}
          </Button>
        ) : null}
        <Button size="xs" variant="ghost" onClick={props.onViewHistory}>
          {copy("work.cowork.w2b.replaced.viewHistoryAction")}
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={copy("work.cowork.w2b.replaced.dismissAction")}
          onClick={props.onDismiss}
        >
          <XIcon aria-hidden />
        </Button>
      </div>
    </div>
  );
}

function HistoryBody(props: {
  readonly copy: WorkCoworkCopy;
  readonly list: ListState;
  readonly rows: ReadonlyArray<WorkHistoryRow>;
  readonly restore: RestoreState;
  readonly timeOf: (row: WorkHistoryRow) => string;
  readonly fileName: string;
  readonly dirty: boolean;
  readonly onRetryLoad: () => void;
  readonly onAsk: (row: WorkHistoryRow) => void;
  readonly onCancel: () => void;
  readonly onConfirm: (row: WorkHistoryRow) => void;
}) {
  const { copy, list, restore } = props;
  if (list.status === "loading") {
    return (
      <div role="status" className="flex flex-1 items-center justify-center gap-2 p-6 text-xs">
        <Spinner className="size-3.5" />
        <span className="text-muted-foreground">{copy("work.cowork.w2b.history.loading")}</span>
      </div>
    );
  }
  if (list.status === "error") {
    return (
      <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
        <p className="text-center text-xs text-muted-foreground">
          {copy("work.cowork.w2b.history.loadError")}
        </p>
        <Button size="xs" variant="outline" onClick={props.onRetryLoad}>
          {copy("work.cowork.w2b.history.retryAction")}
        </Button>
      </div>
    );
  }
  const busy = restore.status === "restoring";
  const sourceLabel = (row: WorkHistoryRow) =>
    row.source === null ? null : copy(WORK_HISTORY_SOURCE_COPY[row.source]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {props.rows[0] !== undefined ? (
        <div className="px-5 pt-3">
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => props.onAsk(props.rows[0]!)}
          >
            {copy("work.cowork.w2b.history.restoreAction")}
          </Button>
        </div>
      ) : null}
      <ol className="min-h-0 flex-1 overflow-y-auto px-2 py-2" aria-busy={busy}>
        <li className="flex items-center gap-2 rounded-md px-3 py-2 text-xs">
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
            {props.fileName}
          </span>
          <span className="rounded-full bg-muted px-2 py-px text-2xs text-muted-foreground">
            {copy("work.cowork.w2b.history.currentBadge")}
          </span>
        </li>
        {props.rows.map((row) => {
          const label = sourceLabel(row);
          const time = props.timeOf(row);
          const selected =
            restore.status !== "idle" && restore.row.entry.entryId === row.entry.entryId;
          return (
            <li
              key={row.entry.entryId}
              data-work-history-entry={row.entry.entryId}
              className={
                selected
                  ? "flex items-center gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs"
                  : "flex items-center gap-2 rounded-md px-3 py-2 text-xs hover:bg-muted/40"
              }
            >
              <span className="min-w-0 flex-1 truncate text-foreground">
                {label === null ? time : copy("work.cowork.w2b.history.entryMeta", label, time)}
              </span>
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => props.onAsk(row)}>
                {copy("work.cowork.w2b.history.restoreSelectedAction")}
              </Button>
            </li>
          );
        })}
      </ol>
      {props.rows.length === 0 ? (
        <div className="flex flex-col gap-1 px-5 pb-6 text-center">
          <p className="text-sm font-medium text-foreground">
            {copy("work.cowork.w2b.history.emptyTitle")}
          </p>
          <p className="text-xs text-muted-foreground">
            {copy("work.cowork.w2b.history.emptyBody")}
          </p>
        </div>
      ) : null}
      {restore.status !== "idle" ? (
        <RestorePanel
          copy={copy}
          restore={restore}
          time={props.timeOf(restore.row)}
          fileName={props.fileName}
          dirty={props.dirty}
          onCancel={props.onCancel}
          onConfirm={() => props.onConfirm(restore.row)}
        />
      ) : null}
    </div>
  );
}

function RestorePanel(props: {
  readonly copy: WorkCoworkCopy;
  readonly restore: Exclude<RestoreState, { readonly status: "idle" }>;
  readonly time: string;
  readonly fileName: string;
  readonly dirty: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const { copy, restore } = props;
  if (restore.status === "restoring") {
    return (
      <div role="status" className="flex items-center gap-2 border-t px-5 py-3 text-xs">
        <Spinner className="size-3.5" />
        {copy("work.cowork.w2b.history.restoring")}
      </div>
    );
  }
  if (restore.status === "done") {
    return (
      <div role="status" className="flex items-center gap-2 border-t px-5 py-3 text-xs">
        <span className="min-w-0 flex-1 text-foreground">
          {copy("work.cowork.w2b.history.restoreSuccessNamed", props.fileName, props.time)}
        </span>
        <Button size="xs" variant="ghost" onClick={props.onCancel}>
          {copy("work.cowork.w2b.history.closeAction")}
        </Button>
      </div>
    );
  }
  const error = restore.status === "error";
  return (
    <div
      role={error ? "alert" : "group"}
      aria-labelledby="work-history-restore-title"
      className="flex flex-col gap-2 border-t px-5 py-3"
    >
      <p id="work-history-restore-title" className="text-sm font-medium text-foreground">
        {copy("work.cowork.w2b.history.restoreConfirmTitle", props.time)}
      </p>
      <p className="text-xs text-muted-foreground">
        {error
          ? copy(
              restore.stale
                ? "work.cowork.w2b.history.restoreConflictError"
                : "work.cowork.w2b.history.restoreError",
            )
          : copy(
              props.dirty
                ? "work.cowork.w2b.history.restoreConfirmDirtyBody"
                : "work.cowork.w2b.history.restoreConfirmBody",
            )}
      </p>
      <div className="flex justify-end gap-1.5">
        <Button size="xs" variant="ghost" onClick={props.onCancel}>
          {copy("work.cowork.w2b.conflict.cancelAction")}
        </Button>
        <Button size="xs" variant="default" onClick={props.onConfirm}>
          {error
            ? copy("work.cowork.w2b.history.retryAction")
            : copy("work.cowork.w2b.history.restoreSelectedAction")}
        </Button>
      </div>
    </div>
  );
}
