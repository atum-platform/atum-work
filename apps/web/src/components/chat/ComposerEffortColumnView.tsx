import { T, useGT } from "gt-react";
import { CheckIcon } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/**
 * The model picker's effort column as plain props: no traits, settings or picker context. The
 * composer's `ComposerEffortColumn` feeds it from the selected model's traits; another host can
 * feed it from its own model data.
 */

export const COLUMN_ROW =
  "flex h-8 w-full shrink-0 cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-sm text-foreground outline-none hover:bg-foreground/[0.09] focus-visible:bg-foreground/[0.09] disabled:cursor-not-allowed disabled:opacity-64";

/** One level the column offers. */
export interface EffortLevel {
  readonly id: string;
  readonly label: string;
  /** Shown on hover; the column is too narrow to print it under the label. */
  readonly description?: string | undefined;
  readonly isDefault?: boolean | undefined;
}

function ColumnRow(props: {
  label: string;
  description?: string | undefined;
  selected: boolean;
  /** The column's one tab stop: the selected level, else the first when none shows as selected. */
  tabStop: boolean;
  isDefault?: boolean | undefined;
  disabled?: boolean | undefined;
  onPick: () => void;
}) {
  const gt = useGT();
  const rowProps = {
    type: "button",
    role: "radio",
    "aria-checked": props.selected,
    disabled: props.disabled,
    "data-effort-row": true,
    // Focus lands on a level after a model pick, and a typed letter finds one by its label.
    "data-effort-level": props.label,
    // Up and Down move between rows.
    tabIndex: props.tabStop ? 0 : -1,
    className: COLUMN_ROW,
    onClick: props.onPick,
  } as const;
  const content = (
    <>
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
      {props.selected ? (
        <>
          {props.isDefault ? (
            <span className="sr-only">
              {gt("Default", { $context: "marks the default option" })}
            </span>
          ) : null}
          <CheckIcon aria-hidden="true" className="size-3.5" />
        </>
      ) : props.isDefault ? (
        <span className="text-muted-foreground/70 text-xs">
          {gt("Default", { $context: "marks the default option" })}
        </span>
      ) : null}
    </>
  );
  if (!props.description) return <button {...rowProps}>{content}</button>;
  return (
    <Tooltip>
      <TooltipTrigger render={<button {...rowProps} />}>{content}</TooltipTrigger>
      <TooltipPopup side="right" className="max-w-56">
        {props.description}
      </TooltipPopup>
    </Tooltip>
  );
}

/** Up and Down move between the column's rows; a typed letter jumps to the next level it starts. */
function moveBetweenEffortRows(event: KeyboardEvent<HTMLElement>) {
  const arrow = event.key === "ArrowDown" || event.key === "ArrowUp";
  if (
    !arrow &&
    (event.key.length !== 1 ||
      event.key.trim() === "" ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.nativeEvent.isComposing)
  )
    return;
  // An option's side menu is a React child here, but it moves through its own items.
  if (!event.currentTarget.contains(event.target as Node)) return;
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-effort-row]:not(:disabled)"),
  );
  const index = rows.findIndex((row) => row === document.activeElement);
  const next = arrow
    ? rows[Math.min(rows.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)))]
    : [...rows.slice(index + 1), ...rows.slice(0, index + 1)].find((row) =>
        row.dataset.effortLevel?.toLowerCase().startsWith(event.key.toLowerCase()),
      );
  if (!next) return;
  event.preventDefault();
  event.stopPropagation();
  next.focus();
  next.scrollIntoView({ block: "nearest" });
}

export interface EffortLevelRowsProps {
  /** Names the radio group, such as the model's reasoning option. */
  readonly label: string;
  readonly levels: ReadonlyArray<EffortLevel>;
  readonly selectedId: string | null | undefined;
  readonly onSelect: (id: string) => void;
  /** Disables every level, such as while the prompt asks for Ultrathink. */
  readonly locked?: boolean | undefined;
  /** Says why the levels are locked, above them. */
  readonly lockedNote?: ReactNode;
}

/** The levels as one radio group; the selected one holds the column's tab stop. */
export function EffortLevelRows(props: EffortLevelRowsProps) {
  // A level the column does not offer (an "Ultrathink:" prefix) leaves the first as the tab stop.
  const shown = props.levels.some((level) => level.id === props.selectedId);
  return (
    <div role="radiogroup" aria-label={props.label} className="flex flex-col gap-0.5">
      {props.locked && props.lockedNote ? (
        <div className="px-2 pb-1.5 text-muted-foreground/80 text-xs">{props.lockedNote}</div>
      ) : null}
      {props.levels.map((level, index) => (
        <ColumnRow
          key={level.id}
          label={level.label}
          selected={level.id === props.selectedId}
          tabStop={shown ? level.id === props.selectedId : index === 0}
          description={level.description}
          isDefault={level.isDefault}
          disabled={props.locked}
          onPick={() => props.onSelect(level.id)}
        />
      ))}
    </div>
  );
}

export function NoEffortRow() {
  return (
    <div className="flex h-8 items-center px-2 text-muted-foreground text-sm">
      <T>No effort levels</T>
    </div>
  );
}

export interface ComposerEffortColumnViewProps extends Partial<
  Omit<EffortLevelRowsProps, "label">
> {
  /** The column's heading, such as the reasoning option's name. */
  readonly heading: string;
  /** The selected model's short name, at the heading's end. */
  readonly modelLabel?: ReactNode;
  /** Names the levels' radio group; the heading by default. */
  readonly levelsLabel?: string | undefined;
  /** Rows below the levels (or instead of them), such as a model's other options. */
  readonly children?: ReactNode;
}

/**
 * The effort column: a heading in line with the search row, then the levels. With neither levels
 * nor children it says the model has no effort levels.
 */
export function ComposerEffortColumnView(props: ComposerEffortColumnViewProps) {
  const levels =
    props.levels && props.levels.length > 0 ? (
      <EffortLevelRows
        label={props.levelsLabel ?? props.heading}
        levels={props.levels}
        selectedId={props.selectedId}
        onSelect={props.onSelect ?? (() => {})}
        locked={props.locked}
        lockedNote={props.lockedNote}
      />
    ) : null;
  const hasChildren = props.children !== undefined && props.children !== null;
  return (
    <>
      {/* Matches the search row's box, so one rule runs across the top of the popup. */}
      <div className="shrink-0 px-3 pt-2.5">
        <div className="flex h-8.25 -translate-y-px items-center gap-2 border-b border-border/70 pb-1.5 text-sm">
          <span className="text-muted-foreground">{props.heading}</span>
          <span className="ms-auto min-w-0 truncate text-muted-foreground text-xs">
            {props.modelLabel}
          </span>
        </div>
      </div>
      {/* pt-2.5 puts the first level on the same line as the first model. */}
      <div
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-2 pt-2.5 pb-1.5"
        // Capture, so Up and Down on an option row move rows instead of opening its menu.
        onKeyDownCapture={moveBetweenEffortRows}
      >
        {levels}
        {hasChildren ? props.children : levels ? null : <NoEffortRow />}
      </div>
    </>
  );
}
