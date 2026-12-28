// Atum Work graft: inert `expo-camera` (§1.4). QR pairing is gone and composer capture is
// deferred; the host's camera purpose string is Drive-scan specific. Nothing opens the camera.
const deniedPermission = {
  granted: false,
  status: "denied",
  canAskAgain: false,
  expires: "never",
} as const;

export function CameraView(_props: unknown) {
  return null;
}

// oxlint-disable-next-line t3code/no-hookless-use-function -- Inert graft stand-in for the aliased hook; the name is the module's API.
export function useCameraPermissions() {
  return [deniedPermission, async () => deniedPermission, async () => deniedPermission] as const;
}

export const Camera = {
  getCameraPermissionsAsync: async () => deniedPermission,
  requestCameraPermissionsAsync: async () => deniedPermission,
  isAvailableAsync: async () => false,
};

export type CameraType = "front" | "back";
