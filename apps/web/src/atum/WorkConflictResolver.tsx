/**
 * The dirty-editor conflict choices (Keep mine, Take the assistant's or Use the newer file, See
 * changes). The person's unsaved edits stay in the editor until they pick one. Keep mine writes
 * over the newer file against its hash, so the newer file is kept in version history; the other
 * choices load the file from disk. Outside writes are never described as merged or protected.
 */
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";

import { compareLines, comparableLines, type WorkComparison } from "./workCompareText";
import { useWorkCoworkCopy } from "./workCoworkW2bCopy";

export interface WorkConflictEditor {
  readonly conflictDisk: () => { readonly bytes: Uint8Array; readonly sha256: string } | null;
  /** Writes the unsaved edits over the newer file; `clean` once saved. */
  readonly keepMine: () => Promise<{ readonly status: "clean" | "dirty" | "conflict" | "failed" }>;
  /** Loads the file from disk, dropping the unsaved edits. */
  readonly reloadFromDisk: () => Promise<void>;
  /** The editor's current document, unsaved edits included. */
  readonly serialize: () => Promise<Uint8Array | null>;
}

export interface WorkConflictResolverProps {
  readonly relativePath: string;
  readonly fileName: string;
  readonly editor: WorkConflictEditor;
  /** The assistant wrote the newer file (otherwise it changed directly on disk). */
  readonly byAssistant: boolean;
}

type Busy = "saving" | "loading" | null;
type Failure = "save" | "load" | null;

export function WorkConflictResolver(props: WorkConflictResolverProps) {
  const copy = useWorkCoworkCopy();
  const [dialogOpen, setDialogOpen] = useState(true);
  const [busy, setBusy] = useState<Busy>(null);
  const [failure, setFailure] = useState<Failure>(null);
  const [comparison, setComparison] = useState<WorkComparison | "loading" | null>(null);
  const { editor, fileName, byAssistant } = props;
  const takeLabel = copy(
    byAssistant
      ? "work.cowork.w2b.conflict.takeAssistantsAction"
      : "work.cowork.w2b.conflict.useNewerFileAction",
  );

  const keepMine = async () => {
    setBusy("saving");
    setFailure(null);
    const result = await editor.keepMine().catch(() => ({ status: "failed" as const }));
    setBusy(null);
    if (result.status === "conflict") {
      setFailure("save");
      setComparison(null);
      setDialogOpen(true);
      return;
    }
    setDialogOpen(false);
    setComparison(null);
    if (result.status === "clean") {
      toastManager.add({
        type: "success",
        title: copy("work.cowork.w2b.conflict.keptMineSuccess", fileName),
      });
    }
  };

  const takeNewer = async () => {
    setBusy("loading");
    setFailure(null);
    const loaded = await editor.reloadFromDisk().then(
      () => true,
      () => false,
    );
    setBusy(null);
    if (!loaded) {
      setFailure("load");
      return;
    }
    setDialogOpen(false);
    setComparison(null);
    toastManager.add({
      type: "success",
      title: copy(
        byAssistant
          ? "work.cowork.w2b.conflict.tookAssistantsSuccess"
          : "work.cowork.w2b.conflict.usedNewerSuccess",
        fileName,
      ),
    });
  };

  const seeChanges = async () => {
    setComparison("loading");
    const disk = editor.conflictDisk();
    const mine = await editor.serialize().catch(() => null);
    if (disk === null || mine === null) {
      setComparison(compareLines([], []));
      return;
    }
    const [mineLines, diskLines] = await Promise.all([
      comparableLines(props.relativePath, mine),
      comparableLines(props.relativePath, disk.bytes),
    ]);
    setComparison(compareLines(mineLines, diskLines));
  };

  const actions = (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy !== null}
        onClick={() => {
          setDialogOpen(false);
          setComparison(null);
        }}
      >
        {copy("work.cowork.w2b.conflict.cancelAction")}
      </Button>
      <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void takeNewer()}>
        {takeLabel}
      </Button>
      <Button size="sm" disabled={busy !== null} onClick={() => void keepMine()}>
        {copy("work.cowork.w2b.conflict.keepMineAction")}
      </Button>
    </>
  );

  const status =
    busy === "saving"
      ? copy("work.cowork.w2b.conflict.savingMineStatus")
      : busy === "loading"
        ? copy("work.cowork.w2b.conflict.loadingNewerStatus")
        : null;
  const error =
    failure === "save"
      ? copy("work.cowork.w2b.conflict.saveError")
      : failure === "load"
        ? copy("work.cowork.w2b.conflict.loadError")
        : null;

  return (
    <>
      <div
        role="alert"
        data-work-conflict-bar=""
        className="flex shrink-0 flex-wrap items-center gap-2 border-b border-warning/20 bg-warning-surface px-3 py-1.5 text-xs text-warning-foreground"
      >
        <span className="min-w-0 flex-1">
          {copy("work.cowork.w2b.conflict.namedTitle", fileName)}
        </span>
        <Button size="xs" variant="outline" onClick={() => void seeChanges()}>
          {copy("work.cowork.w2b.conflict.seeChangesAction")}
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={busy !== null}
          onClick={() => void takeNewer()}
        >
          {takeLabel}
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={busy !== null}
          onClick={() => void keepMine()}
        >
          {copy("work.cowork.w2b.conflict.keepMineAction")}
        </Button>
      </div>
      <Dialog
        open={dialogOpen && comparison === null}
        onOpenChange={(open) => {
          if (!open && busy === null) setDialogOpen(false);
        }}
      >
        <DialogPopup showCloseButton={false} data-work-conflict-dialog="">
          <DialogHeader>
            <DialogTitle>{copy("work.cowork.w2b.conflict.namedTitle", fileName)}</DialogTitle>
            <DialogDescription>
              {copy(
                byAssistant
                  ? "work.cowork.w2b.conflict.assistantBody"
                  : "work.cowork.w2b.conflict.externalBody",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <p className="text-xs text-muted-foreground">
                {copy("work.cowork.w2b.conflict.preservationNote")}
              </p>
              <div>
                <Button size="xs" variant="outline" onClick={() => void seeChanges()}>
                  {copy("work.cowork.w2b.conflict.seeChangesAction")}
                </Button>
              </div>
              {status !== null ? (
                <p
                  role="status"
                  className="flex items-center gap-1.5 text-xs text-muted-foreground"
                >
                  <Spinner className="size-3" />
                  {status}
                </p>
              ) : null}
              {error !== null ? (
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>{actions}</DialogFooter>
        </DialogPopup>
      </Dialog>
      <Dialog
        open={comparison !== null}
        onOpenChange={(open) => {
          if (!open && busy === null) setComparison(null);
        }}
      >
        <DialogPopup showCloseButton={false} className="sm:max-w-3xl" data-work-see-changes="">
          <DialogHeader>
            <DialogTitle>{copy("work.cowork.w2b.conflict.seeChangesTitle", fileName)}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            {comparison === "loading" || comparison === null ? (
              <div role="status" className="flex justify-center p-6">
                <Spinner className="size-4" />
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <CompareColumn
                  label={copy("work.cowork.w2b.conflict.seeChangesMineLabel")}
                  lines={comparison.mine}
                  tone="mine"
                />
                <CompareColumn
                  label={copy(
                    byAssistant
                      ? "work.cowork.w2b.conflict.seeChangesAssistantLabel"
                      : "work.cowork.w2b.conflict.seeChangesDiskLabel",
                  )}
                  lines={comparison.disk}
                  tone="disk"
                />
              </div>
            )}
            {status !== null ? (
              <p role="status" className="mt-3 flex items-center gap-1.5 text-xs">
                <Spinner className="size-3" />
                {status}
              </p>
            ) : null}
            {error !== null ? (
              <p role="alert" className="mt-3 text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>{actions}</DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

function CompareColumn(props: {
  readonly label: string;
  readonly lines: WorkComparison["mine"];
  readonly tone: "mine" | "disk";
}) {
  return (
    <section className="flex min-w-0 flex-col gap-1.5" aria-label={props.label}>
      <h3 className="text-xs font-medium text-muted-foreground">{props.label}</h3>
      <div
        className="max-h-[50dvh] min-h-24 overflow-auto rounded-md border bg-muted/30 p-2 text-xs leading-relaxed"
        data-work-compare={props.tone}
      >
        {props.lines.map((line, index) => (
          <p
            // Lines repeat; position is the identity within this read-only snapshot.
            // oxlint-disable-next-line react/no-array-index-key -- Static comparison rows never reorder.
            key={index}
            data-changed={line.changed ? "" : undefined}
            className={cn(
              "min-h-[1.25rem] whitespace-pre-wrap break-words px-1",
              line.changed &&
                (props.tone === "mine"
                  ? "rounded-sm bg-warning-surface text-warning-foreground"
                  : "rounded-sm bg-primary/10 text-foreground"),
            )}
          >
            {line.text}
          </p>
        ))}
      </div>
    </section>
  );
}
