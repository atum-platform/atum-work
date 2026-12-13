import { useGT } from "gt-react";
import { FileSearchIcon, FolderSearchIcon, XIcon } from "lucide-react";

import { Button } from "~/components/ui/button";

export interface WorkMissingFileStateProps {
  readonly relativePath: string;
  readonly onFindInDrive: () => void;
  readonly onClose: () => void;
}

/**
 * Honest W1b missing-file state for tabs whose file was moved or deleted.
 * Keeps the tab open so nothing silently disappears, offering Find in Drive and Close.
 */
export function WorkMissingFileState(props: WorkMissingFileStateProps) {
  const gt = useGT();
  return (
    <div
      role="status"
      data-slot="work-missing-file-state"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-6 py-8 text-center"
    >
      <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <FileSearchIcon className="size-5" aria-hidden />
      </div>
      <div className="flex max-w-sm flex-col gap-1.5">
        <p className="text-sm font-medium text-foreground">{gt`This file was moved or deleted`}</p>
        <p className="break-all font-mono text-2xs text-muted-foreground">{props.relativePath}</p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button variant="outline" size="sm" onClick={props.onFindInDrive}>
          <FolderSearchIcon className="size-3.5" aria-hidden />
          {gt`Find in Drive`}
        </Button>
        <Button variant="ghost" size="sm" onClick={props.onClose}>
          <XIcon className="size-3.5" aria-hidden />
          {gt`Close`}
        </Button>
      </div>
    </div>
  );
}
