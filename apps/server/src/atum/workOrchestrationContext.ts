import type {
  ActivePanelContext,
  CompanyWorkActor,
  WorkDocumentFormat,
} from "@t3tools/contracts";
import * as Context from "effect/Context";

export interface AtumPendingLaunchFlags {
  readonly hidden?: boolean;
  readonly unattended?: true;
  readonly cloudBrowserRelay?: true;
  readonly activePanelContext?: ActivePanelContext | undefined;
  readonly workFormat?: WorkDocumentFormat;
}

/**
 * Leaf Context.References shared between Atum Layer wrappers and retained orchestration seams
 * (`Orchestrator.ts`, `ProviderSessionManager.ts`) without introducing circular module imports.
 */
export const AtumPendingLaunchContext = Context.Reference<AtumPendingLaunchFlags | undefined>(
  "t3/atum/AtumPendingLaunchContext",
  { defaultValue: () => undefined },
);

export const AtumPendingCompanyActor = Context.Reference<CompanyWorkActor | undefined>(
  "t3/atum/AtumPendingCompanyActor",
  { defaultValue: () => undefined },
);

export const AtumWakeOnInterimAfterPosition = Context.Reference<number | undefined>(
  "t3/atum/AtumWakeOnInterimAfterPosition",
  { defaultValue: () => undefined },
);

export interface AtumPendingSessionFlags {
  readonly unattended?: true;
  readonly cloudBrowserRelay?: true;
}

export const AtumPendingSessionFlagsRef = Context.Reference<AtumPendingSessionFlags | undefined>(
  "t3/atum/AtumPendingSessionFlags",
  { defaultValue: () => undefined },
);
