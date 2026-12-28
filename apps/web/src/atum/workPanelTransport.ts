import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { ArtifactFileSync } from "../components/files/artifactFileSync";
import {
  createEnvironmentSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ScopedThreadRef,
  WorkPanelBrokerConnectInput,
  WorkPanelBrokerRespondInput,
  WorkPanelBrokerServerEvent,
  WorkPanelReportInput,
  WorkPanelReportResult,
} from "@t3tools/contracts";
import { WORK_WS_METHODS } from "@t3tools/shared/workRpc";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  createThreadViewStateSyncController,
  getOrCreateWorkWindowId,
  type ThreadViewStateSyncController,
  type ThreadViewStateSyncTransport,
} from "./workPanel";
import { subscribeWorkPanelStream } from "./workPanelStreamStore";
import { createWorkRpcCommand, subscribeWorkRpc } from "./workRpcClient";

const makeWorkPanelReportCommand = () =>
  createWorkRpcCommand({
    label: "environment-data:work:panel-report",
    tag: WORK_WS_METHODS.workPanelReport,
  });

let cachedReportCommand: ReturnType<typeof makeWorkPanelReportCommand> | undefined;

function getWorkPanelReportCommand() {
  cachedReportCommand ??= makeWorkPanelReportCommand();
  return cachedReportCommand;
}

const liveWorkPanelTransport: ThreadViewStateSyncTransport = {
  subscribeServerState: (ref, listener) =>
    subscribeWorkPanelStream(ref, (state) => {
      listener({
        workPanelState: state.workPanelState,
        streamLive: state.streamLive,
      });
    }),
  report: async (
    environmentId: EnvironmentId,
    input: WorkPanelReportInput,
  ): Promise<WorkPanelReportResult | null> => {
    try {
      const result = await runAtomCommand(
        appAtomRegistry,
        getWorkPanelReportCommand(),
        { environmentId, input },
        { reportFailure: false, reportDefect: false },
      );
      if (result._tag === "Success") {
        return result.value;
      }
      return null;
    } catch {
      return null;
    }
  },
};

export function attachLiveWorkThreadViewStateSync(
  ref: ScopedThreadRef,
): ThreadViewStateSyncController {
  return createThreadViewStateSyncController(ref, liveWorkPanelTransport);
}

type BrokerRequest = Exclude<WorkPanelBrokerServerEvent, { kind: "connected" }>;
type Editor = Pick<
  ArtifactFileSync,
  "dirty" | "editorInstanceId" | "flush" | "lookupLiveRequest"
> & {
  /** Reported so the server can refuse a live edit for an older version before dispatching it. */
  readonly editorVersion?: number | undefined;
  /** Present on studio editors that apply live edits in place (plan 5.5). */
  readonly liveEdit?:
    | ((
        event: Extract<BrokerRequest, { kind: "live_edit" }>,
      ) => Promise<WorkPanelBrokerRespondInput>)
    | undefined;
};

export async function answerWorkEditorRequest(
  editor: Editor | undefined,
  event: BrokerRequest,
): Promise<WorkPanelBrokerRespondInput> {
  const { requestId } = event;
  if (event.kind === "flush") {
    const result = await editor?.flush().catch(() => undefined);
    return {
      kind: "flush",
      requestId,
      state: result?.status ?? "failed",
      diskSha256: result?.diskSha256 ?? null,
      editorVersion: result?.editorVersion ?? 0,
    };
  }
  if (event.kind === "dedup_query") {
    const record = editor?.lookupLiveRequest(event.queryRequestId);
    return record?.found
      ? {
          kind: "dedup_query",
          requestId,
          found: true,
          outcome: record.outcome,
          editorVersion: record.editorVersion,
        }
      : { kind: "dedup_query", requestId, found: false };
  }
  if (editor?.liveEdit !== undefined) {
    return editor.liveEdit(event).catch(() => ({
      kind: "live_edit" as const,
      requestId,
      status: "failed" as const,
      reason: "editor_error",
    }));
  }
  // The backup Word editor only accepts file-backed replacements.
  return { kind: "live_edit", requestId, status: "stale_target", reason: "file_backed_editor" };
}

const makeBrokerCommands = () => ({
  update: createWorkRpcCommand({
    label: "environment-data:work:broker-files",
    tag: WORK_WS_METHODS.workPanelBrokerUpdateOpenFiles,
  }),
  respond: createWorkRpcCommand({
    label: "environment-data:work:broker-response",
    tag: WORK_WS_METHODS.workPanelBrokerRespond,
  }),
});

const editorGroups = new Map<
  string,
  {
    editors: Map<string, Editor>;
    refresh: () => void;
    close: () => void;
  }
>();

export function attachWorkEditor(ref: ScopedThreadRef, relativePath: string, editor: Editor) {
  const key = scopedThreadKey(ref);
  let group = editorGroups.get(key);
  if (!group) {
    const editors = new Map([[relativePath, editor]]);
    const { environmentId, threadId } = ref;
    const commands = makeBrokerCommands();
    const openFiles = () =>
      Array.from(editors, ([path, sync]) => ({
        relativePath: path,
        editorInstanceId: sync.editorInstanceId,
        dirty: sync.dirty,
        // Only live-edit editors report a version; the backup editor's report stays as it was.
        ...(sync.liveEdit === undefined || sync.editorVersion === undefined
          ? {}
          : { editorVersion: sync.editorVersion }),
      }));
    const options = { reportFailure: false, reportDefect: false };
    const refresh = () => {
      void runAtomCommand(
        appAtomRegistry,
        commands.update,
        {
          environmentId,
          input: { threadId, openFiles: openFiles() },
        },
        options,
      ).catch(() => undefined);
    };
    const events = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
      label: "environment-data:work:editor",
      idleTtlMs: 0,
      subscribe: (input: WorkPanelBrokerConnectInput) =>
        subscribeWorkRpc(WORK_WS_METHODS.workPanelBrokerConnect, input).pipe(
          Stream.tap((event) =>
            Effect.promise(async () => {
              if (event.kind === "connected") {
                refresh();
                return;
              }
              const input = await answerWorkEditorRequest(editors.get(event.relativePath), event);
              await runAtomCommand(
                appAtomRegistry,
                commands.respond,
                { environmentId, input },
                options,
              ).catch(() => undefined);
            }),
          ),
        ),
    });
    const close = appAtomRegistry.mount(
      events({
        environmentId,
        input: { threadId, windowId: getOrCreateWorkWindowId(), openFiles: openFiles() },
      }),
    );
    group = { editors, refresh, close };
    editorGroups.set(key, group);
  } else {
    group.editors.set(relativePath, editor);
    group.refresh();
  }
  const active = group;
  let boundPath = relativePath;
  return {
    refresh: active.refresh,
    rebind(nextRelativePath: string) {
      const trimmed = nextRelativePath.trim();
      if (trimmed.length === 0 || trimmed === boundPath) return;
      if (active.editors.get(boundPath) === editor) {
        active.editors.delete(boundPath);
      }
      boundPath = trimmed;
      active.editors.set(boundPath, editor);
      active.refresh();
    },
    dispose() {
      if (active.editors.get(boundPath) !== editor) return;
      active.editors.delete(boundPath);
      if (active.editors.size) active.refresh();
      else {
        active.close();
        editorGroups.delete(key);
      }
    },
  };
}
