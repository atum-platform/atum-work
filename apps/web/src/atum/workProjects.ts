import { isAtumWorkBuild, useActiveAtumSurfaceMode } from "./surfaceMode";

/** True while the active chat is in Work mode, where T3's "thread" reads "session". */
export function useWorkLanguage(): boolean {
  const mode = useActiveAtumSurfaceMode();
  return isAtumWorkBuild && mode === "work";
}
