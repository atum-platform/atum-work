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
export interface WorkSubmitAccessBridge {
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
   * The host's title bar names the open thread (from `reportSidebar`'s `thread`), so the chat column drops
   * its own breadcrumb row. Older hosts leave it unset and keep the row.
   */
  readonly hostsThreadTitle?: boolean;
  /** Threads asking for the person and threads finished unseen, for the host's rail badge. */
  reportAttention?(snapshot: { waiting: number; finished: number }): Promise<void>;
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
  readonly prepareCodexSignIn?: () => Promise<boolean>;
  readonly openProviderSignIn?: (provider: WorkPlanProvider, url: string) => Promise<boolean>;
  readonly copyAntigravitySignIn?: (url: string) => Promise<boolean>;
}

export function submitWorkLearning(
  input: WorkLearningSubmission,
  context: {
    readonly work: boolean;
    readonly draft: boolean;
    readonly running?: boolean;
    readonly supported: boolean;
    readonly prepareAttachments?: () => Promise<ReadonlyArray<WorkAttachmentReference>>;
  },
  bridge: WorkSubmitAccessBridge | undefined = globalThis.window?.atumWork,
): Promise<WorkLearningResult> | undefined {
  const bound = input.threadId.startsWith("work-learning-");
  if (bound && context.running) return Promise.resolve({ status: "running" });
  if (!bound && (!context.work || !context.draft || !context.supported)) return undefined;
  if (context.prepareAttachments) {
    if (!bridge?.submitLearning || !bridge.supportsLearningAttachments || !context.supported) {
      return bound ? Promise.resolve({ status: "unavailable" }) : undefined;
    }
    const submit = bridge.submitLearning;
    return context.prepareAttachments().then(
      (attachments) =>
        submit({ ...input, attachments })
          .then((result): WorkLearningResult =>
            bound && result.status === "standalone" ? { status: "unavailable" } : result,
          )
          .catch(() => ({ status: "unavailable" })),
      (error: unknown): WorkLearningResult => ({
        status: "attachment-error",
        ...(error instanceof Error ? { message: error.message } : {}),
      }),
    );
  }
  if (!bridge?.submitLearning || !context.supported)
    return bound ? Promise.resolve({ status: "standalone" }) : undefined;
  return bridge.submitLearning(input).catch(() => ({ status: "unavailable" }));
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
