import type { WorkDocumentFormat } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { FileSpreadsheetIcon, FileTextIcon, PaletteIcon, PresentationIcon } from "lucide-react";

import { Button } from "../components/ui/button";

/** Work's start chips, the one way to open a new file (owner 2026-11-29: no Create menu beside them). */
export function WorkSessionChips({
  disabled,
  onChoose,
}: {
  disabled: boolean;
  onChoose: (format: WorkDocumentFormat) => Promise<void>;
}) {
  const gt = useGT();
  const chips = [
    { format: "docx", label: gt("Write"), Icon: FileTextIcon },
    { format: "svg", label: gt("Design"), Icon: PaletteIcon },
    { format: "xlsx", label: gt("Analyze numbers"), Icon: FileSpreadsheetIcon },
    { format: "pptx", label: gt("Slides"), Icon: PresentationIcon },
  ] as const;
  return (
    <div className="flex flex-wrap justify-center gap-2 pt-3" data-atum-work-session-chips="">
      {chips.map(({ format, label, Icon }) => (
        <Button
          key={format}
          type="button"
          size="sm-pill"
          variant="secondary"
          disabled={disabled}
          onClick={() => void onChoose(format)}
        >
          <Icon aria-hidden />
          {label}
        </Button>
      ))}
    </div>
  );
}
