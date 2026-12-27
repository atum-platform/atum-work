import icons from "../../../src/atum/phosphor-icons.json";

export type AkIconName = keyof typeof icons.light;
export type AkIconWeight = "light" | "fill";

/** Path data of a kit Phosphor icon, backing vendored `pet-kit/pet/pet-face.tsx`. */
export function akIconPaths(name: AkIconName, weight: AkIconWeight = "light"): readonly string[] {
  return icons[weight][name];
}
