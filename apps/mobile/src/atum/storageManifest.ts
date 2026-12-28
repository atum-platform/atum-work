/**
 * Every T3-owned storage location of the graft (plan §3.4), in the shape and key order of Swift
 * `WorkGraftStorageManifest` (WorkGraftLifecycle.swift). Dependency-free: build-apple.mjs imports it.
 */

/** The one Keychain service every graft SecureStore call uses (`stubs/scopedSecureStore.ts`). */
export const ATUM_GRAFT_KEYCHAIN_SERVICE = "com.atum.mobile.work-graft";

/** expo-secure-store writes `:no-auth` / `:auth` services and still reads the bare one. */
export const ATUM_GRAFT_KEYCHAIN_SERVICES: ReadonlyArray<string> = [
  ATUM_GRAFT_KEYCHAIN_SERVICE,
  `${ATUM_GRAFT_KEYCHAIN_SERVICE}:no-auth`,
  `${ATUM_GRAFT_KEYCHAIN_SERVICE}:auth`,
];

/**
 * Reserved key tag. `T3DpopKeys.swift` is stateless CryptoKit (the private key is stored through
 * SecureStore under `t3code.cloud.dpop-proof-key`), so no tagged key exists at v0.1.16. Swift
 * requires a non-empty tag list; deleting an absent tag is idempotent and verifies as empty.
 */
export const ATUM_GRAFT_RESERVED_KEYCHAIN_TAG = "com.atum.mobile.work-graft.dpop";

/** Swift `WorkGraftStorageManifest.requiredKeys`. */
export const WORK_GRAFT_REQUIRED_KEYCHAIN_KEYS: ReadonlyArray<string> = [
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

/** The JSON document the Swift wiper decodes. Field order = Swift `Inventory` declaration order. */
export interface WorkGraftStorageManifest {
  readonly keychainKeys: ReadonlyArray<string>;
  readonly keychainServices: ReadonlyArray<string>;
  readonly keychainTags: ReadonlyArray<string>;
  readonly sqliteDatabase: string;
  readonly draftDirectories: ReadonlyArray<string>;
  readonly attachmentDirectories: ReadonlyArray<string>;
  readonly temporaryUploadPatterns: ReadonlyArray<string>;
  readonly outboxDirectories: ReadonlyArray<string>;
  readonly outboxFiles: ReadonlyArray<string>;
  readonly previewDirectories: ReadonlyArray<string>;
  readonly diagramDirectories: ReadonlyArray<string>;
  readonly pdfDirectories: ReadonlyArray<string>;
  readonly imageVideoDirectories: ReadonlyArray<string>;
  readonly otherFiles: ReadonlyArray<string>;
  readonly otherDirectories: ReadonlyArray<string>;
  readonly tunnelCookieOrigins: ReadonlyArray<string>;
  readonly urlCacheSince: "firstWorkMount";
}

export const WORK_GRAFT_MANIFEST_KEYS = [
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
] as const satisfies ReadonlyArray<keyof WorkGraftStorageManifest>;

export const WORK_GRAFT_STORAGE_MANIFEST: WorkGraftStorageManifest = {
  keychainKeys: [
    ...WORK_GRAFT_REQUIRED_KEYCHAIN_KEYS,
    // P1-B overlay peer fence (`peerEnvironments.ts` ATUM_PEER_STATE_KEY).
    "t3code.atum.peer-state.v1",
    // Launch-time owner fence (`ownerTokenStore.ts` ATUM_OWNER_TOKEN_KEY).
    "t3code.atum.owner-token.v1",
    // Static keys outside Swift's required list (`permissionUpdateNotice.ts`, `voiceGrantStorage.ts`).
    "t3code.permission-update.v1",
    "t3code.voice.audio-grant.v1",
  ],
  keychainServices: ATUM_GRAFT_KEYCHAIN_SERVICES,
  keychainTags: [ATUM_GRAFT_RESERVED_KEYCHAIN_TAG],
  // expo-sqlite `defaultDatabaseDirectory` = Documents/SQLite (`SQLiteModule.swift`).
  sqliteDatabase: "Documents/SQLite/t3code-client.db",
  draftDirectories: ["Documents/composer-drafts", "Documents/pull-request-drafts"],
  attachmentDirectories: [
    "Documents/t3-composer-attachments",
    "Library/Caches/t3-attachment-downloads",
    // Picker and manipulator copies the composer reads (`composerImages.ts`, `composerImageFit.ts`).
    "Library/Caches/DocumentPicker",
    "Library/Caches/ImagePicker",
    "Library/Caches/ImageManipulator",
  ],
  temporaryUploadPatterns: [
    "tmp/t3-upload-*",
    "Library/Caches/t3-upload-*",
    "tmp/t3-save-*",
    "tmp/t3-preview-*",
  ],
  outboxDirectories: ["Documents/thread-outbox"],
  outboxFiles: ["Documents/thread-triage-outbox.json"],
  previewDirectories: ["Library/Caches/t3-composer-previews"],
  diagramDirectories: ["Library/Caches/t3-diagrams"],
  // PDF previews are read from the attachment download cache (`pdfPreview.ts`); listed again so
  // the category the Swift schema requires names a real location.
  pdfDirectories: ["Library/Caches/t3-attachment-downloads"],
  imageVideoDirectories: [
    // expo-image uses `SDImageCache.shared` (`ImageLoader.swift`); project favicons land here too.
    "Library/Caches/com.hackemist.SDImageCache",
    // expo-video `VideoCacheManager.expoVideoCacheDirectory`.
    "Library/Caches/expo-video-cache",
  ],
  otherFiles: ["Documents/voice-audio-grant-id", "Documents/t3-diff-highlight-trace.jsonl"],
  otherDirectories: [
    "Documents/incoming-shares",
    // `T3ComposerEditorView.swift` writes pasted images under the temporary directory.
    "tmp/t3-composer-paste",
  ],
  // Tunnel origins are per Mac and only known at run time; see ATUM_STORAGE_SCHEMA_GAPS.
  tunnelCookieOrigins: [],
  urlCacheSince: "firstWorkMount",
};

/**
 * Real T3 locations the Swift schema of `WorkGraftLifecycle.swift` (P1-G) cannot express yet.
 * Shipped in the receipt so assembly fixes the schema before G1.2a; never silently dropped.
 */
export const ATUM_STORAGE_SCHEMA_GAPS: ReadonlyArray<{
  readonly location: string;
  readonly evidence: string;
  readonly reason: string;
}> = [
  {
    location: "tunnel cookie origins",
    evidence: "atum.work.peers/1 httpBaseUrl (validated https origin under .atumplatform.com)",
    reason: "Per-Mac origins are runtime data; the host must union its recorded origins",
  },
];

export type StorageApiPattern =
  | "SecureStore."
  | "Paths.document"
  | "Paths.cache"
  | "openDatabaseAsync"
  | "new Directory("
  | "new File(";

export const STORAGE_API_PATTERNS: ReadonlyArray<StorageApiPattern> = [
  "SecureStore.",
  "Paths.document",
  "Paths.cache",
  "openDatabaseAsync",
  "new Directory(",
  "new File(",
];

export interface StorageSiteCoverage {
  /** Exact number of matches per pattern in the file; a new call site changes the count. */
  readonly sites: Readonly<Partial<Record<StorageApiPattern, number>>>;
  /** Manifest locations (as `field:value`) that cover everything those sites can write. */
  readonly covers: ReadonlyArray<string>;
  readonly note?: string;
}

const KEYCHAIN = ATUM_GRAFT_KEYCHAIN_SERVICES.map((service) => `keychainServices:${service}`);

/** Storage call sites under `src/` (tests excluded), keyed by path relative to `src/`. */
export const ATUM_STORAGE_SITE_COVERAGE: Readonly<Record<string, StorageSiteCoverage>> = {
  "atum/stubs/scopedSecureStore.ts": {
    sites: { "SecureStore.": 7 },
    covers: KEYCHAIN,
    note: "The wrapper every graft SecureStore call goes through (scopedSecureStore.ts).",
  },
  "atum/ownerTokenStore.ts": {
    sites: { "SecureStore.": 1 },
    covers: ["keychainKeys:t3code.atum.owner-token.v1", ...KEYCHAIN],
  },
  "components/ComposerAttachmentStrip.tsx": {
    sites: { "Paths.document": 1 },
    covers: ["attachmentDirectories:Documents/t3-composer-attachments"],
    note: "Resolves an owned attachment URI; writes nothing.",
  },
  "features/cloud/dpop.ts": {
    sites: { "SecureStore.": 2 },
    covers: ["keychainKeys:t3code.cloud.dpop-proof-key", ...KEYCHAIN],
  },
  "features/cloud/managedRelayTokenStore.ts": {
    sites: { "SecureStore.": 3 },
    covers: ["keychainKeys:t3code.cloud.relay-access-tokens", ...KEYCHAIN],
  },
  "features/connection/permissionUpdateNotice.ts": {
    sites: { "SecureStore.": 2 },
    covers: ["keychainKeys:t3code.permission-update.v1", ...KEYCHAIN],
  },
  "features/diffs/nativeReviewDiffTrace.ts": {
    sites: { "Paths.document": 1, "new File(": 1 },
    covers: ["otherFiles:Documents/t3-diff-highlight-trace.jsonl"],
  },
  "features/files/ZipArchiveView.tsx": {
    sites: { "new File(": 1 },
    covers: ["attachmentDirectories:Library/Caches/t3-attachment-downloads"],
    note: "Reads a downloaded archive.",
  },
  "features/pull-requests/usePullRequestReviewDraft.ts": {
    sites: { "Paths.document": 1, "new Directory(": 1, "new File(": 1 },
    covers: ["draftDirectories:Documents/pull-request-drafts"],
  },
  "features/sharing/IncomingShareProvider.tsx": {
    sites: { "Paths.document": 1, "Paths.cache": 1, "new File(": 3 },
    covers: ["otherDirectories:Documents/incoming-shares"],
    note: "Reads the share inbox; the share extension is excluded from the graft.",
  },
  "features/sharing/incoming-share-storage.ts": {
    sites: { "Paths.document": 1, "new Directory(": 1, "new File(": 3 },
    covers: ["otherDirectories:Documents/incoming-shares"],
  },
  "features/threads/useStartSideChat.ts": {
    sites: { "SecureStore.": 4 },
    covers: KEYCHAIN,
    note: "Dynamic keys; covered by the graft service, not by key.",
  },
  "features/voice-input/VoiceInputProvider.tsx": {
    sites: { "new File(": 1 },
    covers: [],
    note: "Aliased out of the graft bundle (stubs/voiceInput.tsx).",
  },
  "features/voice-input/voiceGrantStorage.ts": {
    sites: { "SecureStore.": 4, "Paths.document": 1, "new File(": 1 },
    covers: [
      "keychainKeys:t3code.voice.audio-grant.v1",
      "otherFiles:Documents/voice-audio-grant-id",
      ...KEYCHAIN,
    ],
    note: "Unreachable in the graft (voice is aliased out); covered anyway.",
  },
  "lib/attachmentDocument.ts": {
    sites: { "new File(": 1 },
    covers: ["attachmentDirectories:Library/Caches/t3-attachment-downloads"],
    note: "Streams a cached download.",
  },
  "lib/attachmentDownload.ts": {
    sites: { "Paths.cache": 1, "new Directory(": 2, "new File(": 3 },
    covers: ["attachmentDirectories:Library/Caches/t3-attachment-downloads"],
  },
  "lib/attachmentUpload.ts": {
    sites: { "Paths.document": 2, "Paths.cache": 1, "new File(": 3 },
    covers: [
      "attachmentDirectories:Documents/t3-composer-attachments",
      "temporaryUploadPatterns:tmp/t3-upload-*",
    ],
    note: "The Caches/t3-upload-* staging file is listed in ATUM_STORAGE_SCHEMA_GAPS.",
  },
  "lib/composerContextClipboard.ts": {
    sites: { "new File(": 1 },
    covers: ["attachmentDirectories:Documents/t3-composer-attachments"],
    note: "Reads the size of an attached file.",
  },
  "lib/composerImageFit.ts": {
    sites: { "new File(": 4 },
    covers: ["attachmentDirectories:Library/Caches/ImageManipulator"],
  },
  "lib/composerImagePreview.ts": {
    sites: { "Paths.cache": 1, "new Directory(": 1, "new File(": 2 },
    covers: ["previewDirectories:Library/Caches/t3-composer-previews"],
  },
  "lib/composerImages.ts": {
    sites: { "Paths.document": 3, "Paths.cache": 1, "new Directory(": 2, "new File(": 12 },
    covers: [
      "attachmentDirectories:Documents/t3-composer-attachments",
      "attachmentDirectories:Library/Caches/DocumentPicker",
      "attachmentDirectories:Library/Caches/ImagePicker",
      "otherDirectories:tmp/t3-composer-paste",
    ],
  },
  "lib/localAttachmentPreview.ts": {
    sites: { "Paths.document": 1, "new File(": 1 },
    covers: ["attachmentDirectories:Documents/t3-composer-attachments"],
  },
  "lib/pdfPreview.ts": {
    sites: { "new File(": 1 },
    covers: ["pdfDirectories:Library/Caches/t3-attachment-downloads"],
  },
  "lib/projectFaviconDatabaseCache.ts": {
    sites: { "new File(": 1 },
    covers: ["imageVideoDirectories:Library/Caches/com.hackemist.SDImageCache"],
    note: "Reads expo-image's cache file for a favicon thumbnail.",
  },
  "native/MermaidCodeBlock.tsx": {
    sites: { "Paths.cache": 1, "new File(": 1 },
    covers: ["diagramDirectories:Library/Caches/t3-diagrams"],
  },
  "persistence/mobile-database.ts": {
    sites: { openDatabaseAsync: 2 },
    covers: ["sqliteDatabase:Documents/SQLite/t3code-client.db"],
  },
  "persistence/mobile-secure-storage.ts": {
    sites: { "SecureStore.": 3 },
    covers: [
      "keychainKeys:t3code.connection-catalog.v1",
      "keychainKeys:t3code.connections",
      "keychainKeys:t3code.preferences",
      "keychainKeys:t3code.preferences.fallback",
      "keychainKeys:t3code.agent-awareness.device-id",
      "keychainKeys:t3code.analytics.device-id",
      "keychainKeys:t3code.agent-awareness.registration",
      "keychainKeys:t3code.recent-thread-shortcuts",
      "keychainKeys:t3code.atum.peer-state.v1",
      ...KEYCHAIN,
    ],
  },
  "state/thread-outbox-storage.ts": {
    sites: { "Paths.document": 1, "new Directory(": 1, "new File(": 1 },
    covers: ["outboxDirectories:Documents/thread-outbox"],
  },
  "state/thread-triage-outbox-storage.ts": {
    sites: { "Paths.document": 1, "new File(": 1 },
    covers: ["outboxFiles:Documents/thread-triage-outbox.json"],
  },
  "state/use-composer-drafts.ts": {
    sites: { "Paths.document": 1, "new Directory(": 1, "new File(": 1 },
    covers: ["draftDirectories:Documents/composer-drafts"],
  },
};

const VALID_ROOTS = ["Documents/", "Library/Caches/", "Library/Application Support/", "tmp/"];

/** Swift `WorkGraftStorageManifest.validPath`. */
export function isValidWorkGraftPath(value: string): boolean {
  return (
    VALID_ROOTS.some((root) => value.startsWith(root)) &&
    !value.includes("*") &&
    !value.includes("\0") &&
    value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
}

/** Mirrors every guard of Swift `WorkGraftStorageManifest.init(from:)`; returns the failures. */
export function validateWorkGraftStorageManifest(manifest: WorkGraftStorageManifest): string[] {
  const failures: string[] = [];
  const check = (ok: boolean, message: string) => {
    if (!ok) failures.push(message);
  };
  const directories = [
    manifest.draftDirectories,
    manifest.attachmentDirectories,
    manifest.outboxDirectories,
    manifest.previewDirectories,
    manifest.diagramDirectories,
    manifest.pdfDirectories,
    manifest.imageVideoDirectories,
    manifest.otherDirectories,
  ];
  const keychain = [manifest.keychainKeys, manifest.keychainServices, manifest.keychainTags];
  const paths = [
    ...directories.flat(),
    ...manifest.outboxFiles,
    ...manifest.otherFiles,
    manifest.sqliteDatabase,
  ];
  check(
    [...directories, ...keychain].every((list) => list.length > 0),
    "every directory and keychain list is non-empty",
  );
  check(
    WORK_GRAFT_REQUIRED_KEYCHAIN_KEYS.every((key) => manifest.keychainKeys.includes(key)),
    "keychainKeys contains every required key",
  );
  check(
    keychain.flat().every((value) => value.trim().length > 0),
    "keychain values are not blank",
  );
  for (const value of paths) check(isValidWorkGraftPath(value), `valid path: ${value}`);
  check(
    manifest.sqliteDatabase.endsWith("/t3code-client.db"),
    "sqliteDatabase is t3code-client.db",
  );
  check(manifest.draftDirectories.length >= 2, "at least two draft directories");
  check(
    manifest.draftDirectories.some((value) => value.endsWith("/pull-request-drafts")),
    "pull-request-drafts listed",
  );
  check(
    manifest.attachmentDirectories.includes("Documents/t3-composer-attachments"),
    "composer attachments listed",
  );
  check(
    manifest.attachmentDirectories.some((value) => value.startsWith("Library/Caches/")),
    "a Caches attachment directory listed",
  );
  check(
    manifest.temporaryUploadPatterns.includes("tmp/t3-upload-*"),
    'temporaryUploadPatterns includes "tmp/t3-upload-*"',
  );
  const validTempPattern = (pattern: string) =>
    /^(?:Documents\/|Library\/Caches\/|Library\/Application Support\/|tmp\/)t3-[A-Za-z0-9._-]+\*$/.test(
      pattern,
    );
  for (const pattern of manifest.temporaryUploadPatterns) {
    check(validTempPattern(pattern), `valid temporary pattern: ${pattern}`);
  }
  check(
    manifest.outboxDirectories.some((value) => value.endsWith("/thread-outbox")),
    "thread-outbox listed",
  );
  check(
    manifest.outboxFiles.some((value) => value.endsWith("/thread-triage-outbox.json")),
    "thread-triage-outbox.json listed",
  );
  check(
    manifest.previewDirectories.some((value) => value.endsWith("/t3-composer-previews")),
    "t3-composer-previews listed",
  );
  check(
    manifest.diagramDirectories.some((value) => value.endsWith("/t3-diagrams")),
    "t3-diagrams listed",
  );
  check(
    manifest.otherFiles.some((value) => value.endsWith("/voice-audio-grant-id")),
    "voice-audio-grant-id listed",
  );
  check(
    manifest.otherFiles.some((value) => value.endsWith("/t3-diff-highlight-trace.jsonl")),
    "t3-diff-highlight-trace.jsonl listed",
  );
  for (const origin of manifest.tunnelCookieOrigins) {
    let ok = false;
    try {
      const url = new URL(origin);
      ok =
        url.protocol === "https:" &&
        url.hostname !== "" &&
        url.username === "" &&
        url.password === "" &&
        origin === url.origin;
    } catch {
      ok = false;
    }
    check(ok, `tunnel cookie origin is a bare https origin: ${origin}`);
  }
  check(manifest.urlCacheSince === "firstWorkMount", 'urlCacheSince == "firstWorkMount"');
  return failures;
}

/** The exact bytes shipped as `storageManifest.json` (stable key order, trailing newline). */
export function serializeWorkGraftStorageManifest(
  manifest: WorkGraftStorageManifest = WORK_GRAFT_STORAGE_MANIFEST,
): string {
  const ordered = Object.fromEntries(WORK_GRAFT_MANIFEST_KEYS.map((key) => [key, manifest[key]]));
  return `${JSON.stringify(ordered, null, 2)}\n`;
}
