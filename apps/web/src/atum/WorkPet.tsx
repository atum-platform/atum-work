import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import {
  clampMenuPosition,
  holdPetPresentation,
  PetStage,
  type PetAction,
  type PetCommand,
  type PetInfo,
  type PetPresentationHandle,
  type PetStageMenuProps,
} from "#atum-pet-kit";
import type { WorkSubmitAccessBridge } from "../components/chat/workSubmitAccess";
import { useNowAfter } from "../hooks/useDeadline";
import { liveShellEnvironmentIdsAtom } from "../state/shell";
import { environmentThreadShells } from "../state/threads";
import { useUiStateStore } from "../uiStateStore";
import { openWorkThread } from "./openThread";
import {
  createWorkPetReactionTracker,
  isWorkPetConflictError,
  nextWorkPetReaction,
  normalizeWorkPetHostState,
  workPetSignals,
  type WorkPetHostState,
  type WorkPetReactionTracker,
} from "./workPet.logic";
import { resolveWorkPetSprite } from "./workPetAssets";

const WORK_PET_PRINCIPAL = "atum:work";
const FALLBACK_MENU_WIDTH = 176;
const FALLBACK_ITEM_HEIGHT = 32;
const FALLBACK_MENU_PADDING = 8;

// Persists session completion streak & baselines across ThreadRouteView/draft remounts per host bridge.
const sessionTrackers = new WeakMap<WorkSubmitAccessBridge, WorkPetReactionTracker>();

function getSessionTracker(bridge: WorkSubmitAccessBridge): WorkPetReactionTracker {
  let tracker = sessionTrackers.get(bridge);
  if (!tracker) {
    tracker = createWorkPetReactionTracker();
    sessionTrackers.set(bridge, tracker);
  }
  return tracker;
}

interface MenuAnchor {
  readonly x: number;
  readonly y: number;
}

type HostPetView =
  | { readonly kind: "loading" | "none" | "hidden" | "unavailable" }
  | {
      readonly kind: "ready";
      readonly revision?: number;
      readonly roaming: boolean;
      readonly canEdit: boolean;
      readonly sprite: PetInfo;
    };

export interface WorkPetProps {
  readonly openThreadRef: ScopedThreadRef | null;
}

function readReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function readWindowFocused(): boolean {
  if (typeof document === "undefined") return true;
  return typeof document.hasFocus === "function" ? document.hasFocus() : true;
}

async function resolveHostPetView(raw: WorkPetHostState | null | undefined): Promise<HostPetView> {
  const normalized = normalizeWorkPetHostState(raw);
  if (normalized.kind !== "ready") return normalized;
  const resolvedSprite = await resolveWorkPetSprite(normalized.sprite);
  if (!resolvedSprite) return { kind: "unavailable" };
  return {
    kind: "ready",
    ...(normalized.revision !== undefined ? { revision: normalized.revision } : {}),
    roaming: normalized.roaming,
    canEdit: normalized.canEdit,
    sprite: resolvedSprite,
  };
}

function WorkPetMenu({ actions, onOpenChange, children }: PetStageMenuProps) {
  const gt = useGT();
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const [position, setPosition] = useState<{ readonly left: number; readonly top: number } | null>(
    null,
  );
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const onOpenChangeRef = useRef(onOpenChange);
  const lastFocusedRef = useRef<HTMLElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest callback for imperative menu listeners
  useEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  }, [onOpenChange]);

  const dismiss = (restoreFocus: boolean) => {
    setAnchor(null);
    setPosition(null);
    onOpenChangeRef.current?.(false);
    if (restoreFocus) {
      lastFocusedRef.current?.focus();
    }
  };

  const openAt = (nextAnchor: MenuAnchor) => {
    if (actions.length === 0) return;
    lastFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setAnchor(nextAnchor);
    onOpenChangeRef.current?.(true);
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (actions.length === 0) return;
    event.preventDefault();
    openAt({ x: event.clientX, y: event.clientY });
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (actions.length === 0) return;
    if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      event.preventDefault();
      const box = triggerRef.current?.getBoundingClientRect();
      openAt(
        box
          ? { x: box.left + box.width / 2, y: box.bottom }
          : { x: window.innerWidth / 2, y: window.innerHeight / 2 },
      );
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clamps portalled menu coordinates against viewport size
  useLayoutEffect(() => {
    if (!anchor) return;
    const rect = menuRef.current?.getBoundingClientRect();
    const width = rect?.width || FALLBACK_MENU_WIDTH;
    const height = rect?.height || actions.length * FALLBACK_ITEM_HEIGHT + FALLBACK_MENU_PADDING;
    setPosition(
      clampMenuPosition(
        anchor,
        { width, height },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  }, [anchor, actions.length]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches window keyboard and pointer-dismiss listeners while open
  useEffect(() => {
    if (!anchor) return;
    const firstEnabled = actions.findIndex((action) => !action.disabled);
    if (firstEnabled >= 0) {
      itemRefs.current[firstEnabled]?.focus();
    } else {
      menuRef.current?.focus();
    }

    const closeFromListener = (restoreFocus: boolean) => {
      setAnchor(null);
      setPosition(null);
      onOpenChangeRef.current?.(false);
      if (restoreFocus) {
        lastFocusedRef.current?.focus();
      }
    };

    const enabledIndices = () =>
      actions.reduce<number[]>((indices, action, index) => {
        if (!action.disabled) indices.push(index);
        return indices;
      }, []);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Tab") {
        if (event.key === "Escape") event.preventDefault();
        closeFromListener(true);
        return;
      }
      const enabled = enabledIndices();
      if (enabled.length === 0) return;
      const currentIndex = itemRefs.current.findIndex((el) => el === document.activeElement);
      const currentPos = enabled.indexOf(currentIndex);

      if (event.key === "ArrowDown") {
        event.preventDefault();
        itemRefs.current[enabled[currentPos < 0 ? 0 : (currentPos + 1) % enabled.length]!]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        itemRefs.current[enabled[currentPos <= 0 ? enabled.length - 1 : currentPos - 1]!]?.focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        itemRefs.current[enabled[0]!]?.focus();
      } else if (event.key === "End") {
        event.preventDefault();
        itemRefs.current[enabled[enabled.length - 1]!]?.focus();
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      closeFromListener(false);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown, { capture: true });
    };
  }, [anchor, actions]);

  return (
    <>
      <div
        className="contents"
        onContextMenu={handleContextMenu}
        onKeyDown={handleTriggerKeyDown}
        ref={triggerRef}
      >
        {children}
      </div>
      {anchor && position && typeof document !== "undefined" && document.body
        ? createPortal(
            <div
              aria-label={gt("Pet actions")}
              className="dropdown-glass fixed z-50 min-w-40 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md [-webkit-app-region:no-drag]"
              data-pet-own=""
              data-work-pet-menu=""
              ref={menuRef}
              role="menu"
              style={{ left: position.left, top: position.top }}
              tabIndex={-1}
            >
              {actions.map((action, index) => (
                <button
                  aria-disabled={action.disabled ? "true" : undefined}
                  className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs text-popover-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground focus:outline-none disabled:pointer-events-none disabled:opacity-50"
                  disabled={action.disabled}
                  key={action.id}
                  onClick={() => {
                    if (action.disabled) return;
                    dismiss(false);
                    action.run();
                  }}
                  ref={(element) => {
                    itemRefs.current[index] = element;
                  }}
                  role="menuitem"
                  tabIndex={-1}
                  type="button"
                >
                  {action.label}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function WorkPetHosted({
  bridge,
  openThreadRef,
}: {
  readonly bridge: WorkSubmitAccessBridge;
  readonly openThreadRef: ScopedThreadRef | null;
}) {
  const gt = useGT();
  const router = useRouter();
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const liveEnvironmentIds = useAtomValue(liveShellEnvironmentIdsAtom);
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);

  const [hostView, setHostView] = useState<HostPetView>({ kind: "loading" });
  const [writePending, setWritePending] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(readReducedMotion);
  const [windowFocused, setWindowFocused] = useState(readWindowFocused);
  const [scheduledDeadline, setScheduledDeadline] = useState<number | null>(null);
  const [bubblePosition, setBubblePosition] = useState<{
    readonly x: number;
    readonly y: number;
  } | null>(null);

  const readSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const presentationRef = useRef<PetPresentationHandle | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads pet state from the Desktop host bridge and re-reads on visibilitychange
  useEffect(() => {
    mountedRef.current = true;
    const readFromHost = async () => {
      if (typeof bridge.getPet !== "function") return;
      const seq = ++readSeqRef.current;
      try {
        const nextView = await resolveHostPetView(await bridge.getPet());
        if (mountedRef.current && seq === readSeqRef.current) {
          setHostView(nextView);
        }
      } catch {
        if (mountedRef.current && seq === readSeqRef.current) {
          setHostView({ kind: "unavailable" });
        }
      }
    };

    void readFromHost();

    const onVisibility = () => {
      if (!document.hidden) {
        void readFromHost();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      mountedRef.current = false;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [bridge]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to prefers-reduced-motion media query
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReducedMotion(query.matches);
    onChange();
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- suspends pet animation when the window loses focus
  useEffect(() => {
    const onFocus = () => setWindowFocused(true);
    const onBlur = () => setWindowFocused(false);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  // Tracks the winning unexpired failure's 30 s deadline; chains cleanly to newer failed threads.
  const now = useNowAfter(scheduledDeadline);
  const signal = workPetSignals({
    threads,
    liveEnvironmentIds,
    localVisits,
    openThreadRef,
    now,
  });
  if (signal.nextChangeAt !== scheduledDeadline) {
    setScheduledDeadline(signal.nextChangeAt);
  }

  const isReady = hostView.kind === "ready";
  const still = reducedMotion || !windowFocused;
  const showYourTurnBubble =
    isReady && signal.bubble === "yourTurn" && signal.waitingThreadRef !== null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the shared PetStage presentation store and wakes a sleeping pet on pointer/key activity
  useEffect(() => {
    if (!isReady) return;
    const handle = holdPetPresentation(WORK_PET_PRINCIPAL, performance.now());
    presentationRef.current = handle;

    const wakeOnActivity = () => {
      const current = handle.store.get();
      const nowMs = performance.now();
      if (current.pose === "sleep") {
        // Fresh commands array reference wakes PetStage's beat() immediately.
        handle.store.set({ ...current, lastActiveAt: nowMs, commands: [...current.commands] });
      } else {
        handle.store.set({ ...current, lastActiveAt: nowMs });
      }
    };

    window.addEventListener("pointerdown", wakeOnActivity, { capture: true, passive: true });
    window.addEventListener("keydown", wakeOnActivity, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", wakeOnActivity, { capture: true });
      window.removeEventListener("keydown", wakeOnActivity, { capture: true });
      presentationRef.current = null;
      handle.release();
    };
  }, [isReady]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the pet position for the "Your turn" bubble only while waiting
  useEffect(() => {
    if (!showYourTurnBubble) return;
    const handle = presentationRef.current;
    if (!handle) return;
    const syncPosition = () => {
      const pos = handle.store.get().position;
      if (!pos) return;
      setBubblePosition((previous) =>
        previous && previous.x === pos.x && previous.y === pos.y ? previous : pos,
      );
    };
    return handle.store.listen(syncPosition);
  }, [showYourTurnBubble]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advances session completion streak and drains queued wave/jump once Work is idle and the menu is closed
  useEffect(() => {
    const canPlay =
      isReady && presentationRef.current !== null && signal.work === "idle" && !still && !menuOpen;
    const step = nextWorkPetReaction(getSessionTracker(bridge), signal, canPlay);
    sessionTrackers.set(bridge, step.tracker);
    if (!step.command || !canPlay) return;
    const handle = presentationRef.current;
    if (!handle) return;
    const current = handle.store.get();
    handle.store.set({
      ...current,
      commands: [step.command],
      lastActiveAt: performance.now(),
    });
  }, [bridge, isReady, menuOpen, signal, still]);

  if (hostView.kind !== "ready") {
    return null;
  }

  const refreshAfterWrite = async () => {
    if (typeof bridge.getPet !== "function") return;
    const seq = ++readSeqRef.current;
    try {
      const nextView = await resolveHostPetView(await bridge.getPet());
      if (mountedRef.current && seq === readSeqRef.current) {
        setHostView(nextView);
      }
    } catch {
      if (mountedRef.current && seq === readSeqRef.current) {
        setHostView({ kind: "unavailable" });
      }
    }
  };

  const sendLocalCommand = (command: PetCommand) => {
    if (signal.work !== "idle") return;
    const handle = presentationRef.current;
    if (!handle) return;
    const current = handle.store.get();
    handle.store.set({
      ...current,
      menuOpen: false,
      commands: [command],
      lastActiveAt: performance.now(),
    });
  };

  const handleHide = () => {
    if (writePending || !hostView.canEdit || typeof bridge.writePet !== "function") return;
    const writePet = bridge.writePet;
    const expectedRevision = hostView.revision;
    setWritePending(true);
    const seq = ++readSeqRef.current;
    void (async () => {
      try {
        const updated = await writePet({
          enabled: false,
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        });
        if (!mountedRef.current) return;
        if (updated?.conflict) {
          await refreshAfterWrite();
          return;
        }
        if (updated) {
          const nextView = await resolveHostPetView(updated);
          if (mountedRef.current && seq === readSeqRef.current) {
            setHostView(nextView);
          }
        }
        await refreshAfterWrite();
      } catch (error) {
        if (!mountedRef.current) return;
        if (isWorkPetConflictError(error)) {
          await refreshAfterWrite();
        } else {
          await refreshAfterWrite();
        }
      } finally {
        if (mountedRef.current) {
          setWritePending(false);
        }
      }
    })();
  };

  const handleOpenWaitingThread = () => {
    if (signal.waitingThreadRef) {
      void openWorkThread(router, signal.waitingThreadRef);
      return;
    }
    if (signal.work === "idle") {
      sendLocalCommand({ action: "wave" });
    }
  };

  const handleMenuOpenChange = (nextMenuOpen: boolean) => {
    setMenuOpen(nextMenuOpen);
    const handle = presentationRef.current;
    if (!handle) return;
    const current = handle.store.get();
    handle.store.set({ ...current, menuOpen: nextMenuOpen });
  };

  // Kit's decide.ts owns the standing pose whenever Work is busy, so disable local gestures while busy.
  const gesturesDisabled = signal.work !== "idle";

  const actions: PetAction[] = [
    {
      id: "wave",
      label: gt("Wave", { $context: "verb, pet gesture menu item" }),
      disabled: gesturesDisabled,
      run: () => sendLocalCommand({ action: "wave" }),
    },
    {
      id: "sit",
      label: gt("Sit", { $context: "verb, pet gesture menu item" }),
      disabled: gesturesDisabled,
      run: () => sendLocalCommand({ action: "sit" }),
    },
    {
      id: "lounge",
      label: gt("Lounge", { $context: "verb, pet gesture menu item" }),
      disabled: gesturesDisabled,
      run: () => sendLocalCommand({ action: "lounge" }),
    },
    {
      id: "hide",
      label: gt("Hide", { $context: "verb, hide companion menu item" }),
      disabled: writePending || !hostView.canEdit || typeof bridge.writePet !== "function",
      run: handleHide,
    },
    ...(typeof bridge.openPetStore === "function"
      ? [
          {
            id: "change",
            label: gt("Change pet…"),
            run: () => {
              void Promise.resolve(bridge.openPetStore?.()).catch(() => undefined);
            },
          },
        ]
      : []),
    ...(typeof bridge.openPetOverlay === "function"
      ? [
          {
            id: "popOut",
            label: gt("Pop out", { $context: "verb, open floating pet window" }),
            run: () => {
              void Promise.resolve(bridge.openPetOverlay?.()).catch(() => undefined);
            },
          },
        ]
      : []),
  ];

  return (
    <div
      className="pointer-events-none absolute inset-x-0 bottom-full z-20 h-56"
      data-pet-stage-root="work"
      data-work-pet-signal={signal.work}
      data-work-pet-still={still ? "true" : "false"}
    >
      <PetStage
        actions={actions}
        info={hostView.sprite}
        Menu={WorkPetMenu}
        onMenuOpen={handleMenuOpenChange}
        onPetClick={handleOpenWaitingThread}
        principal={WORK_PET_PRINCIPAL}
        roaming={hostView.roaming}
        still={still}
        work={signal.work}
      />
      {showYourTurnBubble ? (
        <button
          className="pointer-events-auto absolute z-30 -translate-x-1/2 -translate-y-full rounded-full border border-border bg-popover px-2.5 py-1 text-xs font-medium whitespace-nowrap text-popover-foreground shadow-sm transition-colors hover:bg-accent hover:text-accent-foreground [-webkit-app-region:no-drag]"
          data-work-pet-bubble="yourTurn"
          onClick={handleOpenWaitingThread}
          style={
            bubblePosition
              ? {
                  left: Math.max(48, bubblePosition.x + 48),
                  top: Math.max(28, bubblePosition.y + 8),
                }
              : { left: "18%", bottom: 96 }
          }
          type="button"
        >
          {gt("Your turn")}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Native Work pet standing on the Work composer's top edge. Completely inert when the page has no
 * Atum host pet bridge (`window.atumWork?.getPet`).
 */
export function WorkPet({ openThreadRef }: WorkPetProps) {
  if (typeof window === "undefined" || typeof window.atumWork?.getPet !== "function") {
    return null;
  }
  return <WorkPetHosted bridge={window.atumWork} openThreadRef={openThreadRef} />;
}
