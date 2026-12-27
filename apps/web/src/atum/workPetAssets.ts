import baileyManifest from "../../vendor/pet-kit/pet/assets/bailey/pet.json";
import baileySheetUrl from "../../vendor/pet-kit/pet/assets/bailey/spritesheet.webp";
import cookieManifest from "../../vendor/pet-kit/pet/assets/cookie/pet.json";
import cookieSheetUrl from "../../vendor/pet-kit/pet/assets/cookie/spritesheet.webp";
import gigiManifest from "../../vendor/pet-kit/pet/assets/gigi/pet.json";
import gigiSheetUrl from "../../vendor/pet-kit/pet/assets/gigi/spritesheet.webp";
import mochiManifest from "../../vendor/pet-kit/pet/assets/mochi/pet.json";
import mochiSheetUrl from "../../vendor/pet-kit/pet/assets/mochi/spritesheet.webp";
import type { PetInfo } from "#atum-pet-kit";

export type BundledWorkPetSlug = "bailey" | "cookie" | "gigi" | "mochi";

interface BundledPetManifest {
  readonly id: string;
  readonly displayName: string;
  readonly size?: number;
}

export interface BundledWorkPetAsset {
  readonly slug: BundledWorkPetSlug;
  readonly displayName: string;
  readonly size: number;
  readonly spritesheetUrl: string;
  readonly mime: "image/webp";
}

function toAsset(
  slug: BundledWorkPetSlug,
  manifest: BundledPetManifest,
  spritesheetUrl: string,
): BundledWorkPetAsset {
  return {
    slug,
    displayName: manifest.displayName,
    size: typeof manifest.size === "number" && Number.isFinite(manifest.size) ? manifest.size : 1,
    spritesheetUrl,
    mime: "image/webp",
  };
}

const BUNDLED_WORK_PET_ASSETS: Readonly<Record<BundledWorkPetSlug, BundledWorkPetAsset>> = {
  bailey: toAsset("bailey", baileyManifest, baileySheetUrl),
  cookie: toAsset("cookie", cookieManifest, cookieSheetUrl),
  gigi: toAsset("gigi", gigiManifest, gigiSheetUrl),
  mochi: toAsset("mochi", mochiManifest, mochiSheetUrl),
};

const bundledBase64Cache = new Map<BundledWorkPetSlug, Promise<string | null>>();

function isBundledWorkPetSlug(slug: string | undefined): slug is BundledWorkPetSlug {
  return slug !== undefined && Object.hasOwn(BUNDLED_WORK_PET_ASSETS, slug);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function loadBundledSpritesheetBase64(slug: BundledWorkPetSlug): Promise<string | null> {
  const existing = bundledBase64Cache.get(slug);
  if (existing) return existing;

  const asset = BUNDLED_WORK_PET_ASSETS[slug];
  const pending = (async () => {
    try {
      const response = await fetch(asset.spritesheetUrl);
      if (!response.ok) return null;
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength === 0) return null;
      return bytesToBase64(new Uint8Array(buffer));
    } catch {
      return null;
    }
  })();

  bundledBase64Cache.set(slug, pending);
  const resolved = await pending;
  if (resolved === null) {
    bundledBase64Cache.delete(slug);
  }
  return resolved;
}

/**
 * Resolves a host-provided `PetInfo` for rendering. When the host already supplies
 * `spritesheetBase64` (personal, Store, or host-inlined bundled pets), it returns the sprite
 * untouched with zero fetches. When a host omits `spritesheetBase64` for a bundled breed, it loads
 * the statically bundled `.webp` asset from the Work build.
 */
export async function resolveWorkPetSprite(sprite: PetInfo): Promise<PetInfo | null> {
  if (sprite.spritesheetBase64) return sprite;
  if (!isBundledWorkPetSlug(sprite.slug)) return null;
  const asset = BUNDLED_WORK_PET_ASSETS[sprite.slug];
  const base64 = await loadBundledSpritesheetBase64(asset.slug);
  if (!base64) return null;
  return {
    ...sprite,
    displayName: sprite.displayName ?? asset.displayName,
    size: sprite.size ?? asset.size,
    mime: sprite.mime ?? asset.mime,
    spritesheetBase64: base64,
    spritesheetRevision: sprite.spritesheetRevision ?? `bundled:${asset.slug}`,
  };
}
