import type { ChatAttachment } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import { extractedTextPath } from "../attachmentPaths.ts";
import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as AttachmentClaims from "../orchestration-v2/AttachmentClaims.ts";
import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as DocumentText from "../provider/DocumentText.ts";

function dispatchWasNotAccepted(
  error: Orchestrator.OrchestratorV2Error | ThreadManagement.ThreadManagementError,
) {
  switch (error._tag) {
    case "OrchestratorCommandRejectedError":
    case "OrchestratorThreadAlreadyExistsError":
    case "OrchestratorProjectionError":
    case "OrchestratorProviderAdapterError":
    case "OrchestratorCommandPreviouslyRejectedError":
    case "OrchestratorCommandIdConflictError":
    case "OrchestratorSubagentThreadReadOnlyError":
    case "OrchestratorThreadMovedError":
    case "OrchestratorThreadAboveModeLimitError":
    case "OrchestratorProviderSelectionBusyError":
    case "OrchestratorRuntimeModeAboveCeilingError":
    case "OrchestratorSteerBlockedByQuestionError":
    case "ThreadManagementProviderInstanceDisabledError":
    case "ThreadManagementWorktreeRestoreError":
      return true;
    default:
      return false;
  }
}

const NOOP_DOCUMENT_TEXT = DocumentText.DocumentText.of({
  ensure: Effect.fn("DocumentText.DocumentText.ensure")(() => Effect.undefined),
});

export type McpAttachmentSendError =
  | AttachmentClaims.AttachmentClaimError
  | Effect.Error<ReturnType<ThreadManagement.ThreadManagementService["Service"]["sendToThread"]>>;

/**
 * Attachment-claiming sender for `OrchestratorMcpService.sendToThread` when `FileSystem` and
 * `ServerConfig` are present, with a no-op `DocumentText` fallback.
 */
export const makeMcpAttachmentSender = Effect.fn("AtumMcpSendStage.make")(function* (
  threadManagement: ThreadManagement.ThreadManagementService["Service"],
) {
  const fileSystemOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
  const configOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const documentsOpt = yield* Effect.serviceOption(DocumentText.DocumentText);

  if (Option.isNone(fileSystemOpt) || Option.isNone(configOpt)) {
    return undefined;
  }

  const fileSystem = fileSystemOpt.value;
  const serverConfig = configOpt.value;
  const documents = Option.getOrElse(documentsOpt, () => NOOP_DOCUMENT_TEXT);

  const releaseUnusedClaims = (
    claimedPaths: ReadonlyArray<string>,
    accepted: ReadonlyArray<ChatAttachment>,
  ) => {
    if (claimedPaths.length === 0) return Effect.void;
    const retained = new Set(
      accepted.flatMap((attachment) => {
        const resolved = resolveAttachmentPath({
          attachmentsDir: serverConfig.attachmentsDir,
          attachment,
        });
        return resolved ? [resolved, extractedTextPath(resolved)] : [];
      }),
    );
    return AttachmentClaims.releaseClaimedAttachments(
      claimedPaths.filter((entry) => !retained.has(entry)),
    ).pipe(Effect.provideService(FileSystem.FileSystem, fileSystem));
  };

  return Effect.fn("AtumMcpSendStage.sendToThread")(function* (
    input: ThreadManagement.ThreadManagementSendInput,
  ) {
    const claimed = yield* AttachmentClaims.claimPendingAttachments(input).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(ServerConfig.ServerConfig, serverConfig),
      Effect.provideService(DocumentText.DocumentText, documents),
    );
    return yield* threadManagement
      .sendToThread({ ...input, attachments: claimed.attachments })
      .pipe(
        Effect.tap((result) =>
          releaseUnusedClaims(claimed.claimedPaths, result.message.attachments),
        ),
        Effect.tapError((error) =>
          dispatchWasNotAccepted(error)
            ? AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths).pipe(
                Effect.provideService(FileSystem.FileSystem, fileSystem),
              )
            : Effect.void,
        ),
      );
  });
});
