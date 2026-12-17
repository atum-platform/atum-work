import type { EnvironmentId } from "@t3tools/contracts";
import { LockIcon } from "lucide-react";
import { useState } from "react";

import type { EnvironmentOption } from "../components/BranchToolbar.logic";
import { ComposerContextLabel } from "../components/ComposerContextLabel";
import { EnvironmentMachineIcon } from "../components/EnvironmentMachineIcon";
import { ComposerControl } from "../components/chat/ComposerControl";
import { useComposerMenuProps } from "../components/chat/composerEventScope";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../components/ui/menu";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { useConnectedEnvironmentIds } from "../state/environments";
import { refreshPeerEnvironments, usePeerEnvironments } from "./peerEnvironments";
import {
  buildWorkMachinePickerModel,
  type WorkMachinePickerModel,
  type WorkMachineRow,
  type WorkMachineRowStatus,
} from "./workMachinePicker.logic";
import {
  workMachinePickerCopy,
  workMachinePickerLocale,
  type WorkMachinePickerCopyKey,
  type WorkMachinePickerLocale,
} from "./workMachinePickerCopy";
import { useWorkCoworkLocale } from "./workCoworkW2bCopy";

const STATUS_COPY: Record<Exclude<WorkMachineRowStatus, "available">, WorkMachinePickerCopyKey> = {
  connecting: "connecting",
  sleeping: "sleeping",
  offline: "offline",
  needs_update: "needsUpdate",
};

function rowLabel(row: WorkMachineRow | null, locale: WorkMachinePickerLocale): string {
  return row?.label ?? workMachinePickerCopy("thisMac", locale);
}

export interface WorkMachinePickerViewProps {
  readonly model: WorkMachinePickerModel;
  readonly locale: WorkMachinePickerLocale;
  readonly onEnvironmentChange?: ((environmentId: EnvironmentId) => void) | undefined;
  readonly onOpen?: (() => void) | undefined;
}

/** A Mac of the owner's that cannot take work right now; disabled, with the reason beside it. */
function UnavailableMachineRow({
  row,
  locale,
}: {
  readonly row: WorkMachineRow;
  readonly locale: WorkMachinePickerLocale;
}) {
  const status =
    row.status === "available" ? null : workMachinePickerCopy(STATUS_COPY[row.status], locale);
  return (
    <MenuRadioItem
      value={row.environmentId ?? row.key}
      disabled
      aria-label={status === null ? rowLabel(row, locale) : `${rowLabel(row, locale)}, ${status}`}
      data-work-machine-row={row.key}
      data-status={row.status}
    >
      <span className="flex w-full min-w-0 items-center gap-1.5">
        <EnvironmentMachineIcon kind={row.machine} className="size-3 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{rowLabel(row, locale)}</span>
        {status === null ? null : <MenuItemDetail>{status}</MenuItemDetail>}
      </span>
    </MenuRadioItem>
  );
}

/** The composer's "Run on" pill for Work: which Mac a thread runs on, and why others cannot. */
export function WorkMachinePickerView({
  model,
  locale,
  onEnvironmentChange,
  onOpen,
}: WorkMachinePickerViewProps) {
  const [open, setOpen] = useState(false);
  const composerMenuProps = useComposerMenuProps();
  const copy = (key: WorkMachinePickerCopyKey) => workMachinePickerCopy(key, locale);
  if (!model.visible) return null;
  const activeLabel = rowLabel(model.active, locale);
  const selectable = model.rows.filter((row) => row.status === "available");
  const unavailable = model.rows.filter((row) => row.status !== "available");

  return (
    <Menu
      modal={false}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) onOpen?.();
      }}
    >
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <ComposerControl
                size="xs"
                className="min-w-0 max-w-full"
                aria-label={`${copy("runOn")}: ${activeLabel}`}
                data-work-machine-picker
                data-locked={model.locked ? "" : undefined}
                data-composer-context-control
              />
            }
          />
        }
        label={copy("chooseMachine")}
      >
        <EnvironmentMachineIcon
          kind={model.active?.machine ?? "laptop"}
          className="size-3 shrink-0"
          aria-hidden="true"
        />
        <ComposerContextLabel>{activeLabel}</ComposerContextLabel>
        {model.locked ? (
          <LockIcon className="size-3 shrink-0 opacity-60" aria-hidden="true" />
        ) : null}
      </SharedTooltipTrigger>
      <MenuPopup align="start" side="top" {...composerMenuProps}>
        <MenuGroup>
          <MenuGroupLabel>{copy("runOn")}</MenuGroupLabel>
          <MenuRadioGroup
            value={model.active?.environmentId ?? ""}
            onValueChange={(value) => {
              const row = selectable.find((candidate) => candidate.environmentId === value);
              if (row?.environmentId && !row.active && !model.locked) {
                onEnvironmentChange?.(row.environmentId);
              }
            }}
          >
            {selectable.map((row) => (
              <MenuRadioItem
                key={row.key}
                closeOnClick
                value={row.environmentId ?? row.key}
                disabled={!row.selectable || (onEnvironmentChange === undefined && !row.active)}
                data-work-machine-row={row.key}
              >
                <span className="flex w-full min-w-0 items-center gap-1.5">
                  <EnvironmentMachineIcon
                    kind={row.machine}
                    className="size-3 shrink-0"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 truncate">{rowLabel(row, locale)}</span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            ))}
            {unavailable.map((row) => (
              <UnavailableMachineRow key={row.key} row={row} locale={locale} />
            ))}
          </MenuRadioGroup>
        </MenuGroup>
        {model.showSignInHint ? (
          <>
            <MenuSeparator />
            <p
              className="max-w-64 px-2 py-1.5 text-muted-foreground text-xs"
              data-work-machine-hint
            >
              {copy("signInHint")}
            </p>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

/** Reads the project's machines and the owner's other Macs; invisible for a single Mac. */
export function WorkMachinePicker(props: {
  readonly environments: ReadonlyArray<EnvironmentOption>;
  readonly activeEnvironmentId: EnvironmentId | null;
  readonly onEnvironmentChange?: ((environmentId: EnvironmentId) => void) | undefined;
}) {
  const locale = workMachinePickerLocale(useWorkCoworkLocale());
  const peerState = usePeerEnvironments();
  const connectedEnvironmentIds = new Set<string>(useConnectedEnvironmentIds());
  const model = buildWorkMachinePickerModel({
    environments: props.environments,
    activeEnvironmentId: props.activeEnvironmentId,
    canChangeEnvironment: props.onEnvironmentChange !== undefined,
    peers: peerState.peers,
    connectedEnvironmentIds,
    pairedEnvironmentIdByPeer: peerState.pairedEnvironmentIdByPeer,
  });
  return (
    <WorkMachinePickerView
      model={model}
      locale={locale}
      onEnvironmentChange={props.onEnvironmentChange}
      onOpen={refreshPeerEnvironments}
    />
  );
}

/**
 * Code mode keeps T3's own machine picker; this quiet pill beside it names the owner's Macs that
 * cannot take work right now and why. Opening it asks the host again.
 */
export function PeerMachineStatus(props: {
  readonly environments: ReadonlyArray<EnvironmentOption>;
  readonly activeEnvironmentId: EnvironmentId | null;
}) {
  const [open, setOpen] = useState(false);
  const composerMenuProps = useComposerMenuProps();
  const locale = workMachinePickerLocale(useWorkCoworkLocale());
  const peerState = usePeerEnvironments();
  const connectedEnvironmentIds = new Set<string>(useConnectedEnvironmentIds());
  const unavailable = buildWorkMachinePickerModel({
    environments: props.environments,
    activeEnvironmentId: props.activeEnvironmentId,
    canChangeEnvironment: false,
    peers: peerState.peers,
    connectedEnvironmentIds,
    pairedEnvironmentIdByPeer: peerState.pairedEnvironmentIdByPeer,
  }).rows.filter((row) => row.status !== "available");
  const first = unavailable[0];
  if (first === undefined || first.status === "available") return null;
  const summary = `${rowLabel(first, locale)} · ${workMachinePickerCopy(STATUS_COPY[first.status], locale)}${
    unavailable.length > 1 ? ` +${unavailable.length - 1}` : ""
  }`;
  return (
    <Menu
      modal={false}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) refreshPeerEnvironments();
      }}
    >
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <ComposerControl
                size="xs"
                className="min-w-0 max-w-full opacity-70"
                aria-label={summary}
                data-peer-machine-status
                data-composer-context-control
              />
            }
          />
        }
        label={workMachinePickerCopy("chooseMachine", locale)}
      >
        <EnvironmentMachineIcon
          kind={first.machine}
          className="size-3 shrink-0"
          aria-hidden="true"
        />
        <ComposerContextLabel>{summary}</ComposerContextLabel>
      </SharedTooltipTrigger>
      <MenuPopup align="start" side="top" {...composerMenuProps}>
        <MenuGroup>
          <MenuGroupLabel>{workMachinePickerCopy("runOn", locale)}</MenuGroupLabel>
          <MenuRadioGroup value="">
            {unavailable.map((row) => (
              <UnavailableMachineRow key={row.key} row={row} locale={locale} />
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

/** Whether the composer has a machine row to show, decided before it lays out the context row. */
export function useWorkMachinePresence(
  environments: ReadonlyArray<EnvironmentOption>,
  activeEnvironmentId: EnvironmentId | null,
) {
  const peerState = usePeerEnvironments();
  const connectedEnvironmentIds = new Set<string>(useConnectedEnvironmentIds());
  const model = buildWorkMachinePickerModel({
    environments,
    activeEnvironmentId,
    canChangeEnvironment: false,
    peers: peerState.peers,
    connectedEnvironmentIds,
    pairedEnvironmentIdByPeer: peerState.pairedEnvironmentIdByPeer,
  });
  // A cached project can outlive its machine's connection. Keep it out of Code and shortcut targets too.
  const unavailable = new Set(
    model.rows.filter((row) => row.status !== "available").map((row) => row.environmentId),
  );
  return {
    environments:
      unavailable.size === 0
        ? environments
        : environments.filter(
            (env) =>
              env.environmentId === activeEnvironmentId || !unavailable.has(env.environmentId),
          ),
    pickerVisible: model.visible,
    hasUnavailablePeers: unavailable.size > 0,
  };
}
