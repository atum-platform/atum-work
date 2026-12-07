import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { registerSettingsCloseRequest } from "../atum/hostSettings";
import { getCommandPaletteOpener } from "../commandPaletteStore";
import { isConfirmDialogActive } from "../confirmDialog";
import { useStableCallback } from "../hooks/useStableCallback";
import { cn } from "../lib/utils";
import { useNativeTitlebarHeight } from "../lib/windowControlsOverlay";
import { requestWorkspaceFocus } from "../lib/workspaceFocus";
import { clearPendingSettingsCloseReport, useCloseAppModal } from "./sidebar/mainAppLocation";
import { GlobalVoiceInputIndicator } from "./chat/GlobalVoiceInputIndicator";
import { Button } from "./ui/button";
import { DialogBackdrop } from "./ui/dialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/**
 * A layer open above the dialog: a nested Base UI dialog (Base UI marks the parent popup with
 * `data-nested-dialog-open`), a modal or Base UI popup/select outside this tree that made the popup
 * inert (`[inert]` or `[data-base-ui-inert]`), the shared confirm dialog, or a foreign modal/popup
 * holding focus. Returns that layer when it can be found.
 */
function findLayerAbove(popup: HTMLElement): { readonly layer: HTMLElement | null } | null {
  const focused = document.activeElement;
  const foreignFocus =
    focused instanceof HTMLElement &&
    focused !== document.body &&
    !popup.contains(focused) &&
    focused.closest(
      '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="listbox"], [role="menu"]',
    ) !== null;
  const above =
    popup.hasAttribute("data-nested-dialog-open") ||
    popup.closest("[inert], [data-base-ui-inert]") !== null ||
    isConfirmDialogActive() ||
    foreignFocus;
  if (!above) return null;
  // Portaled popups come after this one in the document, so the last open one is on top.
  const layers = [
    ...document.querySelectorAll<HTMLElement>(
      '[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"]',
    ),
  ].filter(
    (element) =>
      element !== popup && !popup.contains(element) && !element.hasAttribute("data-ending-style"),
  );
  return { layer: layers.at(-1) ?? null };
}

function focusLayer(layer: HTMLElement): void {
  if (layer.contains(document.activeElement)) return;
  const focusTarget =
    layer.querySelector<HTMLElement>(
      '[data-highlighted], [aria-selected="true"], [tabindex="0"], [role="option"], [role="menuitem"]',
    ) ??
    (layer.tabIndex >= 0 || layer.hasAttribute("tabindex")
      ? layer
      : layer.closest<HTMLElement>("[tabindex]")) ??
    layer;
  focusTarget.focus();
}

/**
 * Large modal for the Settings and Usage routes. Esc, the close button, or a press on the
 * backdrop returns to the page that opened it. Keyboard guards that skip dialogs exempt
 * `[data-app-modal]`, because these pages own their shortcuts.
 */
export function AppRouteModal({
  label,
  children,
  settings = false,
  hosted = false,
}: {
  label: string;
  children: ReactNode;
  /** Work's Settings: Atum's Back asks this dialog to close, and hears once the close has landed. */
  settings?: boolean;
  /** Atum draws the frame around it, so it fills the view instead of floating as a window. */
  hosted?: boolean;
}) {
  const closeAppModal = useCloseAppModal();
  const [open, setOpen] = useState(true);
  // Text selection that ends on the backdrop is not a dismissal.
  const backdropPressRef = useRef(false);
  // Focus the surface, not its first control: no stray focus ring, no phone keyboard.
  // On close, return focus to the opener only after a keyboard close; after a pointer close it
  // would paint a focus ring.
  const popupRef = useRef<HTMLDivElement>(null);
  const [opener] = useState(
    () =>
      getCommandPaletteOpener() ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null),
  );
  // Clear the native window controls (macOS traffic lights, the Windows and Linux caption
  // buttons). Below sm the modal fills the window and leaves that strip empty; up to lg its
  // 1.5rem inset is shorter than the strip.
  const nativeTitlebarHeight = useNativeTitlebarHeight();

  // The one dismissal every exit runs: Esc, the close button, a backdrop press, and the host's Back.
  // Closing unmounts a focused field without a blur, so commit-on-blur rows would drop what was
  // typed. Blur first so they commit.
  const dismiss = () => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && popupRef.current?.contains(focused)) focused.blur();
    setOpen(false);
  };
  const requestClose = useStableCallback((): "closing" | "declined" => {
    if (!open) return "closing";
    const popup = popupRef.current;
    if (!popup) return "declined";
    // Behind an editor, confirm dialog or foreign modal the close button is unreachable, so Back is
    // too: hand focus to that layer and change nothing else. A saving editor refuses on its own.
    const above = findLayerAbove(popup);
    if (above) {
      if (above.layer) focusLayer(above.layer);
      return "declined";
    }
    dismiss();
    return "closing";
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Registers this dialog's dismissal with the Atum host bridge while mounted.
  useEffect(() => {
    if (!settings) return;
    clearPendingSettingsCloseReport();
    return registerSettingsCloseRequest(requestClose);
  }, [requestClose, settings]);

  return (
    <DialogPrimitive.Root
      open={open}
      // Portaled layers outside this tree (toasts, Clerk, confirm dialogs) are not backdrop presses.
      disablePointerDismissal
      onOpenChange={(nextOpen, eventDetails) => {
        if (nextOpen) return;
        // Esc while another modal/popup layer is open above this dialog (Base UI Select/Menu or Clerk)
        // belongs to that layer, even if focus was blurred to document.body.
        const target = eventDetails.event.target;
        if (
          eventDetails.reason === "escape-key" &&
          ((popupRef.current && findLayerAbove(popupRef.current) !== null) ||
            (target !== document.body &&
              target instanceof Node &&
              !popupRef.current?.contains(target)))
        ) {
          return eventDetails.cancel();
        }
        dismiss();
      }}
      onOpenChangeComplete={(nextOpen) => {
        // Every close of this dialog is intentional; the host hears of it once it has landed.
        if (!nextOpen) void closeAppModal({ reportClose: settings });
      }}
    >
      <DialogPrimitive.Portal>
        <DialogBackdrop />
        <DialogPrimitive.Viewport
          style={
            {
              "--app-modal-titlebar-height": `${nativeTitlebarHeight}px`,
              "--app-modal-top-inset": `max(env(safe-area-inset-top), ${nativeTitlebarHeight}px)`,
              "--app-modal-sm-top": `max(1.5rem, ${nativeTitlebarHeight}px)`,
            } as CSSProperties
          }
          // Electron hit-tests drag regions under the backdrop regardless of z-index; without
          // this, presses above the modal move the window instead of dismissing it.
          className={cn(
            "fixed inset-0 z-50 flex items-center justify-center [-webkit-app-region:no-drag]",
            !hosted && "sm:p-6 sm:pt-(--app-modal-sm-top) lg:p-10",
          )}
          onPointerDown={(event) => {
            backdropPressRef.current = event.target === event.currentTarget;
          }}
          onClick={(event) => {
            if (backdropPressRef.current && event.target === event.currentTarget) dismiss();
            backdropPressRef.current = false;
          }}
        >
          <DialogPrimitive.Popup
            ref={popupRef}
            initialFocus={popupRef}
            finalFocus={(closeType) => {
              if (closeType !== "keyboard" || !opener?.isConnected) return false;
              if (!opener.closest("[inert]")) return opener;
              // The thread behind the modal stays inert until the route closes, so its area
              // takes focus once it is usable again.
              const area = opener.closest<HTMLElement>("[data-workspace-area]");
              if (area?.dataset.workspaceArea)
                requestWorkspaceFocus({ area: area.dataset.workspaceArea });
              return false;
            }}
            aria-label={label}
            data-slot="dialog-popup"
            data-app-modal=""
            data-host-framed={hosted ? "" : undefined}
            className={cn(
              "relative flex size-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground outline-none transition-[opacity,scale] duration-150 ease-out [-webkit-app-region:no-drag] data-ending-style:opacity-0 data-starting-style:opacity-0",
              // Atum draws the bar above the view, so the pages fill it edge to edge.
              !hosted &&
                "max-sm:pt-(--app-modal-top-inset) max-sm:pb-safe data-ending-style:scale-[0.985] data-starting-style:scale-[0.985] sm:max-h-[60rem] sm:max-w-[80rem] sm:rounded-2xl sm:border sm:shadow-2xl/40",
            )}
          >
            {/* The emptied strip still moves the window, as the titlebar it replaces does. */}
            <div
              aria-hidden
              className="absolute inset-x-0 top-0 hidden h-(--app-modal-titlebar-height) [-webkit-app-region:drag] max-sm:block"
            />
            {children}
            <GlobalVoiceInputIndicator />
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function AppRouteModalClose() {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <DialogPrimitive.Close
            aria-label={gt("Close")}
            render={<Button size="icon-sm" variant="ghost" />}
          />
        }
      >
        <XIcon />
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        <T>Close (Esc)</T>
      </TooltipPopup>
    </Tooltip>
  );
}
