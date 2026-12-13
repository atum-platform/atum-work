import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type EnvironmentId,
  type ScopedThreadRef,
  type WorkPanelReportInput,
  type WorkPanelReportResult,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentThreadStateAtom } from "../state/threads";
import {
  createThreadViewStateSyncController,
  type ThreadViewStateSyncController,
  type ThreadViewStateSyncTransport,
} from "./workPanel";

const makeWorkPanelReportCommand = () =>
  createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:work:panel-report",
    tag: WS_METHODS.workPanelReport,
  });

let cachedReportCommand: ReturnType<typeof makeWorkPanelReportCommand> | undefined;

function getWorkPanelReportCommand() {
  cachedReportCommand ??= makeWorkPanelReportCommand();
  return cachedReportCommand;
}

const liveWorkPanelTransport: ThreadViewStateSyncTransport = {
  subscribeServerState: (ref, listener) => {
    const atom = environmentThreadStateAtom(ref.environmentId, ref.threadId);
    return appAtomRegistry.subscribe(
      atom,
      (result) => {
        if (!AsyncResult.isSuccess(result)) return;
        listener({
          workPanelState: result.value.workPanelState,
          streamLive: result.value.status === "live",
        });
      },
      { immediate: true },
    );
  },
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
