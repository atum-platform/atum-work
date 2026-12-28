import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import {
  ATUM_GRAFT_KEYCHAIN_SERVICES,
  ATUM_STORAGE_SCHEMA_GAPS,
  ATUM_STORAGE_SITE_COVERAGE,
  isValidWorkGraftPath,
  serializeWorkGraftStorageManifest,
  STORAGE_API_PATTERNS,
  type StorageApiPattern,
  validateWorkGraftStorageManifest,
  WORK_GRAFT_MANIFEST_KEYS,
  WORK_GRAFT_REQUIRED_KEYCHAIN_KEYS,
  WORK_GRAFT_STORAGE_MANIFEST,
  type WorkGraftStorageManifest,
} from "./storageManifest";

const srcRoot = NodePath.resolve(NodePath.dirname(new URL(import.meta.url).pathname), "..");

/**
 * Pinned copy of Swift `WorkGraftStorageManifest.Inventory` (atum-mobile
 * `ios/Sources/AtumNativeAPI/WorkGraftLifecycle.swift`, branch feat/work-graft-p1g-lifecycle-wipe
 * @ e4bf9bd6), in declaration order. A change on either side must update both.
 */
const SWIFT_INVENTORY_KEYS = [
  "keychainKeys",
  "keychainServices",
  "keychainTags",
  "sqliteDatabase",
  "draftDirectories",
  "attachmentDirectories",
  "temporaryUploadPatterns",
  "outboxDirectories",
  "outboxFiles",
  "previewDirectories",
  "diagramDirectories",
  "pdfDirectories",
  "imageVideoDirectories",
  "otherFiles",
  "otherDirectories",
  "tunnelCookieOrigins",
  "urlCacheSince",
];

const SWIFT_REQUIRED_KEYS = [
  "t3code.connection-catalog.v1",
  "t3code.connections",
  "t3code.cloud.dpop-proof-key",
  "t3code.cloud.relay-access-tokens",
  "t3code.preferences",
  "t3code.preferences.fallback",
  "t3code.agent-awareness.device-id",
  "t3code.analytics.device-id",
  "t3code.agent-awareness.registration",
  "t3code.recent-thread-shortcuts",
];

function listSourceFiles(directory: string): string[] {
  return NodeFS.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : listSourceFiles(full);
    return /\.[cm]?[jt]sx?$/.test(entry.name) && !/\.test\.[cm]?[jt]sx?$/.test(entry.name)
      ? [full]
      : [];
  });
}

/** Matches of `needle` not preceded by an identifier character (`scopedSecureStore.ts` is no site). */
function countOccurrences(source: string, needle: string): number {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...source.matchAll(new RegExp(`(?<![\\w$])${escaped}`, "g"))].length;
}

/** Every storage API call site under `src/`, excluding tests and this manifest's own strings. */
function scanStorageSites(): Record<string, Partial<Record<StorageApiPattern, number>>> {
  const found: Record<string, Partial<Record<StorageApiPattern, number>>> = {};
  for (const file of listSourceFiles(srcRoot)) {
    const relative = NodePath.relative(srcRoot, file).split(NodePath.sep).join("/");
    if (relative === "atum/storageManifest.ts") continue;
    const source = NodeFS.readFileSync(file, "utf8");
    for (const pattern of STORAGE_API_PATTERNS) {
      const count = countOccurrences(source, pattern);
      if (count > 0) (found[relative] ??= {})[pattern] = count;
    }
  }
  return found;
}

describe("Work graft storage manifest", () => {
  it("passes the Swift decoder's validation", () => {
    expect(validateWorkGraftStorageManifest(WORK_GRAFT_STORAGE_MANIFEST)).toEqual([]);
  });

  it("serializes exactly the Swift Inventory keys, in declaration order", () => {
    expect([...WORK_GRAFT_MANIFEST_KEYS]).toEqual(SWIFT_INVENTORY_KEYS);
    const text = serializeWorkGraftStorageManifest();
    expect(text.endsWith("}\n")).toBe(true);
    expect(Object.keys(JSON.parse(text))).toEqual(SWIFT_INVENTORY_KEYS);
    expect(JSON.parse(text)).toEqual(WORK_GRAFT_STORAGE_MANIFEST);
  });

  it("lists every key the Swift wiper requires, and the graft service spellings", () => {
    expect([...WORK_GRAFT_REQUIRED_KEYCHAIN_KEYS].sort()).toEqual([...SWIFT_REQUIRED_KEYS].sort());
    for (const key of SWIFT_REQUIRED_KEYS)
      expect(WORK_GRAFT_STORAGE_MANIFEST.keychainKeys).toContain(key);
    expect(WORK_GRAFT_STORAGE_MANIFEST.keychainServices).toEqual([
      "com.atum.mobile.work-graft",
      "com.atum.mobile.work-graft:no-auth",
      "com.atum.mobile.work-graft:auth",
    ]);
    expect(ATUM_GRAFT_KEYCHAIN_SERVICES).toEqual(WORK_GRAFT_STORAGE_MANIFEST.keychainServices);
  });

  it("mirrors the Swift guards for broken manifests", () => {
    const broken = (patch: Partial<Record<keyof WorkGraftStorageManifest, unknown>>) =>
      validateWorkGraftStorageManifest({
        ...WORK_GRAFT_STORAGE_MANIFEST,
        ...patch,
      } as WorkGraftStorageManifest);
    expect(broken({ keychainKeys: ["t3code.connections"] })).not.toEqual([]);
    expect(broken({ keychainTags: [] })).not.toEqual([]);
    expect(broken({ sqliteDatabase: "Documents/SQLite/other.db" })).not.toEqual([]);
    expect(broken({ draftDirectories: ["Documents/composer-drafts"] })).not.toEqual([]);
    expect(broken({ temporaryUploadPatterns: ["tmp/t3-upload-"] })).not.toEqual([]);
    expect(broken({ temporaryUploadPatterns: ["tmp/t3-upload-*", "tmp/bad*"] })).not.toEqual([]);
    expect(
      broken({ temporaryUploadPatterns: ["tmp/t3-upload-*", "tmp/t3-sub/nested*"] }),
    ).not.toEqual([]);
    expect(broken({ otherFiles: ["Documents/voice-audio-grant-id"] })).not.toEqual([]);
    expect(broken({ tunnelCookieOrigins: ["http://mac.example"] })).not.toEqual([]);
    expect(broken({ previewDirectories: ["../escape/t3-composer-previews"] })).not.toEqual([]);
    expect(broken({ urlCacheSince: "now" })).not.toEqual([]);
  });

  it("accepts only container-relative paths under the four roots", () => {
    expect(isValidWorkGraftPath("Documents/thread-outbox")).toBe(true);
    expect(isValidWorkGraftPath("Library/Application Support/x")).toBe(true);
    for (const bad of [
      "/Documents/x",
      "Documents/../x",
      "Documents//x",
      "Documents/./x",
      "Library/x",
      "tmp/a*",
      "",
    ]) {
      expect(isValidWorkGraftPath(bad)).toBe(false);
    }
  });

  it("accounts for every storage call site under src/ with exact counts", () => {
    const found = scanStorageSites();
    const declared = Object.fromEntries(
      Object.entries(ATUM_STORAGE_SITE_COVERAGE).map(([file, coverage]) => [file, coverage.sites]),
    );
    // A new site, a removed site or a moved file all fail here; update ATUM_STORAGE_SITE_COVERAGE
    // and the manifest together.
    expect(found).toEqual(declared);
  });

  it("only cites locations that are in the manifest", () => {
    const manifest = WORK_GRAFT_STORAGE_MANIFEST as unknown as Record<string, unknown>;
    for (const [file, coverage] of Object.entries(ATUM_STORAGE_SITE_COVERAGE)) {
      for (const location of coverage.covers) {
        const separator = location.indexOf(":");
        const field = location.slice(0, separator);
        const value = location.slice(separator + 1);
        const entry = manifest[field];
        const present = Array.isArray(entry) ? entry.includes(value) : entry === value;
        expect(present, `${file} cites ${location}`).toBe(true);
      }
      if (coverage.covers.length === 0) {
        expect(coverage.note, `${file} needs a reason for no coverage`).toMatch(/Aliased out/);
      }
    }
  });

  it("pins the runtime-only storage location that the host unions at run time", () => {
    expect(ATUM_STORAGE_SCHEMA_GAPS.map((gap) => gap.location)).toEqual(["tunnel cookie origins"]);
  });
});
