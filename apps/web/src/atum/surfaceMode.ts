import { useEffect, useSyncExternalStore } from "react";
import { EnvironmentId, type ProjectId } from "@t3tools/contracts";
import {
  resolveAtumWorkProjectSettings,
  type AtumSurfaceMode,
} from "@t3tools/shared/workSettings";
import { useStableCallback } from "../hooks/useStableCallback";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useAtumWorkSettings, useUpdateAtumWorkSettings } from "./workSettings";

export const isAtumWorkBuild = import.meta.env.VITE_ATUM_WORK_BUILD === "1";
export interface SurfaceModeSnapshot {
  projectId: string;
  mode: AtumSurfaceMode;
}

declare global {
  interface Window {
    atumSurfaceMode?: {
      getSurfaceMode(): SurfaceModeSnapshot | null;
      setSurfaceMode(projectId: string, mode: AtumSurfaceMode): Promise<void>;
    };
  }
}

// The active main chat's mode, for chrome outside ChatView (roster footer, composer menu).
let activeMode: AtumSurfaceMode = isAtumWorkBuild ? "work" : "code";
const activeModeListeners = new Set<() => void>();
function publishActiveMode(mode: AtumSurfaceMode) {
  if (activeMode === mode) return;
  activeMode = mode;
  for (const listener of activeModeListeners) listener();
}
function subscribeActiveMode(listener: () => void) {
  activeModeListeners.add(listener);
  return () => void activeModeListeners.delete(listener);
}
export function useActiveAtumSurfaceMode(): AtumSurfaceMode {
  return useSyncExternalStore(subscribeActiveMode, () => activeMode);
}

export function useAtumSurfaceMode(projectId: ProjectId | null, environmentId?: EnvironmentId) {
  const primary = usePrimaryEnvironmentId();
  const workSettings = useAtumWorkSettings(
    environmentId ?? primary ?? EnvironmentId.make("atum-no-environment"),
  );
  return isAtumWorkBuild
    ? resolveAtumWorkProjectSettings(workSettings, projectId).atumSurfaceMode
    : "code";
}

export function useAtumSurfaceModeController(
  projectId: ProjectId | null,
  environmentId: EnvironmentId,
  active: boolean,
) {
  const mode = useAtumSurfaceMode(projectId, environmentId);
  const workSettings = useAtumWorkSettings(environmentId);
  const updateWorkSettings = useUpdateAtumWorkSettings(environmentId);
  const setMode = useStableCallback(async (id: string, value: AtumSurfaceMode) => {
    if (
      !isAtumWorkBuild ||
      !projectId ||
      id !== projectId ||
      (value !== "work" && value !== "code")
    )
      throw new Error("work_project_unavailable");
    const result = await updateWorkSettings({
      projectSettingsOverrides: {
        [projectId]: {
          ...workSettings.projectSettingsOverrides[projectId],
          atumSurfaceMode: value,
        },
      },
    });
    if (result._tag !== "Success") throw new Error("work_mode_not_saved");
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronizes the active project with the native host and theme root.
  useEffect(() => {
    if (!isAtumWorkBuild || !active) return;
    document.documentElement.dataset.atumMode = mode;
    publishActiveMode(mode);
    const snapshot = projectId ? { projectId, mode } : null;
    const bridge = {
      getSurfaceMode: () => snapshot,
      setSurfaceMode: (id: string, value: AtumSurfaceMode) => setMode(id, value),
    };
    window.atumSurfaceMode = bridge;
    void window.atumWork?.reportSurfaceMode?.(snapshot);
    return () => {
      if (window.atumSurfaceMode === bridge) {
        delete window.atumSurfaceMode;
        void window.atumWork?.reportSurfaceMode?.(null);
      }
    };
  }, [active, mode, projectId, setMode]);
  return {
    mode,
    setMode: (value: AtumSurfaceMode) =>
      projectId ? setMode(projectId, value) : Promise.resolve(),
  };
}

export { isWorkModeHiddenSurface, workModeDisabledShortcuts } from "./surfaceMode.logic";
