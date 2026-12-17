import type { AtumWorkPeerBridge } from "../../atum/peerEnvironments.logic";
import type { ChatFileAttachment, ChatImageAttachment, ModelSelection } from "@t3tools/contracts";

const WORK_PROVIDER_INSTANCE_ID = "atum-managed";

export type WorkPlanProvider = "codex" | "claudeAgent" | "antigravity";

type WorkAccessState = "allowed" | "empty" | "unavailable";

export interface WorkDeliverableIdentity {
  readonly threadId: string;
  readonly runId: string;
  readonly artifactId: string;
}

export interface WorkLearningSubmission {
  readonly threadId: string;
  readonly requestId: string;
  readonly text: string;
  readonly modelSelection: ModelSelection;
  readonly attachments?: ReadonlyArray<WorkAttachmentReference>;
}

export type WorkAttachmentReference = Pick<
  ChatFileAttachment | ChatImageAttachment,
  "id" | "type" | "name" | "mimeType" | "sizeBytes"
>;

export type WorkLearningResult =
  | { readonly status: "started"; readonly threadId: string }
  | { readonly status: "attachment-error"; readonly message?: string }
  | { readonly status: "standalone" | "unavailable" | "running" };

/** The owner view's preload delegates this read to desktop main. */
export interface WorkSubmitAccessBridge extends AtumWorkPeerBridge {
  readonly getConnectAssertion?: () => Promise<string>;
  reportStartupPhase?(phase: "ws-connected" | "providers-ready" | "threads-painted"): Promise<void>;
  reportSurfaceMode?(
    snapshot: import("../../atum/surfaceMode").SurfaceModeSnapshot | null,
  ): Promise<void>;
  /**
   * The thread list's right edge, so the host's title band can line its bell up with it; T3's history; the
   * open thread's right panel; and the open thread's name, repo and branch for the title bar (null: none open).
   */
  reportSidebar?(snapshot: {
    open: boolean;
    edge: number;
    back?: boolean;
    forward?: boolean;
    rightPanel?: "open" | "closed";
    thread: import("../../atum/openThread").AtumOpenThread | null;
  }): Promise<void>;
  /**
   * The host's title band names the open thread (from `reportSidebar`'s `thread`), so Work mode drops its
   * own breadcrumb from the thread header. Older hosts leave it unset and keep the breadcrumb.
   */
  readonly hostsThreadTitle?: boolean;
  /** Threads asking for the person, actively working, and finished unseen, for the host's rail badge and pop-out pet. */
  reportAttention?(snapshot: {
    waiting: number;
    finished: number;
    working?: number;
  }): Promise<void>;
  /** Owner-level Work pet read/write and navigation hooks; absent on older hosts or plain web. */
  readonly getPet?: () => Promise<import("../../atum/workPet.logic").WorkPetHostState | null>;
  readonly writePet?: (patch: {
    readonly enabled: boolean;
    readonly expectedRevision?: number;
  }) => Promise<import("../../atum/workPet.logic").WorkPetHostState | null>;
  readonly openPetStore?: () => Promise<void> | void;
  readonly openPetOverlay?: () => Promise<void> | void;
  readonly readModelAccess: () => Promise<WorkAccessState>;
  /** Opens the existing Protons top-up page; older preloads do not expose it. */
  readonly openProtons?: () => Promise<boolean>;
  readonly getDeliverable?: (identity: WorkDeliverableIdentity) => Promise<{
    readonly state: string;
    readonly name?: string;
    readonly previewName?: string;
    readonly previewDataUrl?: string;
  } | null>;
  readonly openDeliverable?: (
    identity: WorkDeliverableIdentity & { readonly asset?: "preview" },
  ) => Promise<boolean>;
  readonly submitLearning?: (input: WorkLearningSubmission) => Promise<WorkLearningResult>;
  readonly supportsLearningAttachments?: boolean;
  /** Opens Atum's own Settings on a section from a closed list; absent on older hosts. */
  readonly openSettings?: (
    target: import("../../atum/hostSettings").HostSettingsTarget,
  ) => Promise<boolean>;
  /** The Kit shell contract and the window's material, for the shared shell sheet; absent on older hosts. */
  readonly shell?: import("../../atum/shellMaterial").AtumWorkShellInfo;
  /** Atum draws the frame and Back around Work's settings pages; absent on older hosts. */
  readonly hostsSettingsFrame?: boolean;
  /** Work's settings dialog finished an intentional close; absent on older hosts. */
  readonly reportSettingsClosed?: () => Promise<void> | void;
  readonly prepareCodexSignIn?: () => Promise<boolean>;
  readonly openProviderSignIn?: (provider: WorkPlanProvider, url: string) => Promise<boolean>;
  readonly copyAntigravitySignIn?: (url: string) => Promise<boolean>;
  /** Recover orphaned per-origin view state from Desktop's offline LevelDB copy (W1a Step 4). */
  readonly getViewStateImport?: () => Promise<
    import("../../atum/viewStateImport").WorkViewStateImportPayload
  >;
  readonly confirmViewStateImport?: (origins: ReadonlyArray<string>) => Promise<boolean>;
}

export function submitWorkLearning(
  _input: WorkLearningSubmission,
  _context: {
    readonly work: boolean;
    readonly draft: boolean;
    readonly running?: boolean;
    readonly supported: boolean;
    readonly prepareAttachments?: () => Promise<ReadonlyArray<WorkAttachmentReference>>;
  },
  _bridge: WorkSubmitAccessBridge | undefined = globalThis.window?.atumWork,
): Promise<WorkLearningResult> | undefined {
  return undefined;
}

declare global {
  interface Window {
    readonly atumWork?: WorkSubmitAccessBridge;
  }
}

// Lane-specific UI copy lives at this boundary so the send path only sees a refusal or null.
// One plain line each, no balance figure (plan section 9.3). Vietnamese waits for the Q5 locale:
// "Bạn đã hết Proton. Nạp thêm Proton để bắt đầu Work." / "Chưa bắt đầu được Work. Hãy thử lại."
const empty = "You're out of Protons. Add Protons to start Work.";
const unavailable = "Work couldn't start just now. Try again.";
export const WORK_ADD_PROTONS_LABEL = "Add Protons";

export function checkWorkSubmitAccess(
  instanceIds: ReadonlyArray<string>,
  bridge: WorkSubmitAccessBridge | undefined = globalThis.window?.atumWork,
): Promise<string | null> | undefined {
  if (!instanceIds.includes(WORK_PROVIDER_INSTANCE_ID)) return undefined;

  // An absent bridge, rejection or unrecognized response all leave the draft available to retry.
  return Promise.resolve()
    .then(() => bridge?.readModelAccess())
    .then((state) => (state === "allowed" ? null : state === "empty" ? empty : unavailable))
    .catch(() => unavailable);
}

/** The out-of-Protons line gets one top-up action, but only when the preload can open the page. */
export function readWorkProtonsAction(
  error: string | null,
  bridge: WorkSubmitAccessBridge | undefined = globalThis.window?.atumWork,
): (() => void) | null {
  const openProtons = bridge?.openProtons;
  if (error !== empty || typeof openProtons !== "function") return null;
  return () => void openProtons.call(bridge).catch(() => false);
}
