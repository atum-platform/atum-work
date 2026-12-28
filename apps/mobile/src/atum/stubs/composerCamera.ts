// Atum Work graft (§3.1 camera row): composer camera capture is deferred and `expo-camera` is
// excluded. No camera panel is mounted and `takePhoto` resolves "cancelled" immediately; the
// photo-library attachment path is unchanged.
import type { useComposerCamera as UpstreamUseComposerCamera } from "../../features/threads/ComposerCamera";

type ComposerCamera = ReturnType<typeof UpstreamUseComposerCamera>;

const inertCamera: ComposerCamera = {
  camera: null,
  takePhoto: () => Promise.resolve(null),
};

// oxlint-disable-next-line t3code/no-hookless-use-function -- Inert graft stand-in for the aliased hook; the name is the module's API.
export function useComposerCamera(): ComposerCamera {
  return inertCamera;
}
