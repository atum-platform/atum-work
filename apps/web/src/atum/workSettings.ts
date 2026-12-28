import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { WORK_WS_METHODS } from "@t3tools/shared/workRpc";
import {
  DEFAULT_ATUM_WORK_SETTINGS,
  type AtumWorkSettings,
  type AtumWorkSettingsPatch,
} from "@t3tools/shared/workSettings";
import { useCallback, useEffect, useSyncExternalStore } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { createWorkRpcCommand } from "./workRpcClient";
import {
  cachedWorkSettingsByEnvironment,
  inflightWorkSettingsByEnvironment,
  notifyWorkSettingsListeners,
  resetWorkSettingsCacheForTests,
  subscribeWorkSettings,
} from "./workSettingsCache";

let cachedGetCommand:
  | ReturnType<typeof createWorkRpcCommand<typeof WORK_WS_METHODS.workSettingsGet>>
  | undefined;

let cachedUpdateCommand:
  | ReturnType<typeof createWorkRpcCommand<typeof WORK_WS_METHODS.workSettingsUpdate>>
  | undefined;

function getWorkSettingsCommand() {
  cachedGetCommand ??= createWorkRpcCommand({
    label: "environment-data:work:settings:get",
    tag: WORK_WS_METHODS.workSettingsGet,
  });
  return cachedGetCommand;
}

function updateWorkSettingsCommand() {
  cachedUpdateCommand ??= createWorkRpcCommand({
    label: "environment-data:work:settings:update",
    tag: WORK_WS_METHODS.workSettingsUpdate,
  });
  return cachedUpdateCommand;
}

function requestWorkSettings(environmentId: EnvironmentId): void {
  if (
    cachedWorkSettingsByEnvironment.has(environmentId) ||
    inflightWorkSettingsByEnvironment.has(environmentId)
  ) {
    return;
  }
  const token = Symbol();
  inflightWorkSettingsByEnvironment.set(environmentId, token);
  void runAtomCommand(
    appAtomRegistry,
    getWorkSettingsCommand(),
    { environmentId, input: {} },
    { reportFailure: false, reportDefect: false },
  )
    .then((result) => {
      if (
        inflightWorkSettingsByEnvironment.get(environmentId) === token &&
        result._tag === "Success"
      ) {
        cachedWorkSettingsByEnvironment.set(environmentId, result.value);
        notifyWorkSettingsListeners();
      }
    })
    .catch(() => undefined)
    .finally(() => {
      if (inflightWorkSettingsByEnvironment.get(environmentId) === token) {
        inflightWorkSettingsByEnvironment.delete(environmentId);
      }
    });
}

export { resetWorkSettingsCacheForTests };

export function useAtumWorkSettings(environmentId: EnvironmentId | null): AtumWorkSettings {
  const cached = useSyncExternalStore(
    subscribeWorkSettings,
    () => (environmentId === null ? undefined : cachedWorkSettingsByEnvironment.get(environmentId)),
    () => undefined,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetches Work settings once per connected environment.
  useEffect(() => {
    if (environmentId === null) return;
    requestWorkSettings(environmentId);
  }, [environmentId]);

  return cached ?? DEFAULT_ATUM_WORK_SETTINGS;
}

export function useUpdateAtumWorkSettings(environmentId: EnvironmentId) {
  return useCallback(
    async (patch: AtumWorkSettingsPatch) => {
      const result = await runAtomCommand(
        appAtomRegistry,
        updateWorkSettingsCommand(),
        { environmentId, input: { patch } },
        { reportFailure: false, reportDefect: false },
      );
      if (result._tag === "Success") {
        inflightWorkSettingsByEnvironment.delete(environmentId);
        cachedWorkSettingsByEnvironment.set(environmentId, result.value);
        notifyWorkSettingsListeners();
      }
      return result;
    },
    [environmentId],
  );
}
