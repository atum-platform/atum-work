import type { EnvironmentId, RunId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { lazy, Suspense, type ComponentProps } from "react";

import { ComposerSurface } from "../../components/chat/ComposerSurface";
import { GuestShareIndicator } from "../../components/chat/GuestShareControls";
import { WorkDeliverableReceipt } from "../WorkDeliverableReceipt";
import { PeerMachineStatus, WorkMachinePicker } from "../WorkMachinePicker";
import { WorkSessionChips } from "../WorkSessionChips";
import { WorkThreadDetailsPanel } from "../WorkThreadDetailsPanel";

const LazyWorkPet = lazy(() => import("../WorkPet").then((module) => ({ default: module.WorkPet })));

export { PeerMachineStatus, WorkSessionChips, WorkThreadDetailsPanel };

export function AtumWorkPetOverlay(props: {
  readonly active: boolean;
  readonly openThreadRef: ScopedThreadRef | null;
}) {
  if (!props.active) return null;
  return (
    <Suspense fallback={null}>
      <LazyWorkPet openThreadRef={props.openThreadRef} />
    </Suspense>
  );
}

export function AtumDeliverableReceiptSlot(props: {
  readonly run:
    | {
        readonly id: RunId;
        readonly threadId: ThreadId;
        readonly workDeliverableId?: string | undefined;
      }
    | undefined;
}) {
  if (!props.run?.workDeliverableId) return null;
  return (
    <WorkDeliverableReceipt
      key={props.run.workDeliverableId}
      identity={{
        threadId: props.run.threadId,
        runId: props.run.id,
        artifactId: props.run.workDeliverableId,
      }}
    />
  );
}

export function AtumWorkProjectSlot({
  setSlot,
}: {
  readonly setSlot: (el: HTMLElement | null) => void;
}) {
  return (
    <div
      ref={(el) => {
        setSlot(el);
      }}
      className="flex min-w-20 shrink-[999] items-center @max-[26rem]/composer-surface:flex-1"
      data-atum-work-project-row=""
    />
  );
}

export function AtumWorkMachinePickerStrip(props: {
  readonly environments: ComponentProps<typeof WorkMachinePicker>["environments"];
  readonly activeEnvironmentId: EnvironmentId;
  readonly onEnvironmentChange?: ((environmentId: EnvironmentId) => void) | undefined;
}) {
  return (
    <div className="pointer-events-auto">
      <ComposerSurface.ContextStrip className="gap-1 font-normal text-foreground/70 text-xs dark:text-muted-foreground">
        <WorkMachinePicker
          environments={props.environments}
          activeEnvironmentId={props.activeEnvironmentId}
          {...(props.onEnvironmentChange
            ? { onEnvironmentChange: props.onEnvironmentChange }
            : {})}
        />
      </ComposerSurface.ContextStrip>
    </div>
  );
}

export function AtumHostNamedHeaderSlot(props: {
  readonly isServerThread: boolean;
  readonly activeThreadRef: ScopedThreadRef | null;
}) {
  if (!props.isServerThread || !props.activeThreadRef) return null;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <GuestShareIndicator threadRef={props.activeThreadRef} />
    </div>
  );
}
