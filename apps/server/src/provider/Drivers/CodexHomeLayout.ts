// oxlint-disable-next-line effecttsgo/node-builtin-import -- Synchronous SHA-256 matches Codex's keyring key derivation without expanding Effect requirements.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's symlink has no type argument, and Windows needs a junction to link without elevation.
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";

import { ProviderDriverKind, type CodexSettings } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as PlatformError from "effect/PlatformError";

import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";

export interface CodexHomeLayout {
  readonly mode: "direct" | "authOverlay";
  readonly sharedHomePath: string;
  readonly effectiveHomePath: string | undefined;
  readonly continuationKey: string;
}

const KNOWN_SHARED_DIRECTORIES = [
  "sessions",
  "archived_sessions",
  "sqlite",
  "shell_snapshots",
  "worktrees",
  "skills",
  "plugins",
  "cache",
  "logs",
  "mcp-oauth-locks",
  "thread-writer-locks",
] as const;
const KNOWN_SHARED_DIRECTORY_NAMES: ReadonlySet<string> = new Set(KNOWN_SHARED_DIRECTORIES);

// auth.lock guards the shadow home's private auth.json.
const PRIVATE_ENTRY_NAMES = new Set(["auth.json", "auth.lock", "models_cache.json"]);
// Codex writes originator-partitioned catalogs as models_cache.<originator>.json.
const PARTITIONED_MODELS_CACHE_PATTERN = /^models_cache\.[^.]+\.json$/;

function isPrivateEntryName(entryName: string): boolean {
  return PRIVATE_ENTRY_NAMES.has(entryName) || PARTITIONED_MODELS_CACHE_PATTERN.test(entryName);
}

// Finder maintains metadata separately for each directory, including shadow homes.
const SHADOW_LOCAL_ENTRY_NAMES = new Set(["log", "memories", "tmp", ".DS_Store"]);
// Shadow homes may create local runtime locks first; replace them with shared links because they guard shared state.
const REPLACEABLE_SHARED_RUNTIME_ENTRIES = new Set([
  "mcp-oauth-locks",
  "thread-writer-locks",
  ".sqlite-maintenance.lock",
]);

function resolveHomePath(path: Path.Path, home: string, value: string | undefined): string {
  const expanded =
    value && value.trim().length > 0 ? expandHomePath(value, home) : path.join(home, ".codex");
  return path.resolve(expanded);
}

export const resolveCodexHomeLayout = Effect.fn("resolveCodexHomeLayout")(function* (
  config: CodexSettings,
): Effect.fn.Return<CodexHomeLayout, never, Path.Path> {
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const sharedHomePath = resolveHomePath(path, home, config.homePath);
  const shadowHomePath = config.shadowHomePath.trim();
  if (shadowHomePath.length === 0) {
    return {
      mode: "direct",
      sharedHomePath,
      effectiveHomePath: config.homePath.trim().length > 0 ? sharedHomePath : undefined,
      continuationKey: `codex:home:${sharedHomePath}`,
    };
  }

  const effectiveHomePath = path.resolve(expandHomePath(shadowHomePath, home));
  return {
    mode: "authOverlay",
    sharedHomePath,
    effectiveHomePath,
    continuationKey: `codex:home:${sharedHomePath}`,
  };
});

// Codex accepts bundled plugins only from this path under CODEX_HOME. The shared
// config names the original home, so shadow homes must override it through their .tmp link.
const BUNDLED_MARKETPLACE = "openai-bundled";

const quoteCliArg = (value: string) => `"${value.replace(/["\\$`]/g, "\\$&")}"`;

export function codexHomeLaunchArgs(path: Path.Path, layout: CodexHomeLayout, launchArgs: string) {
  const homePath = layout.effectiveHomePath;
  if (layout.mode !== "authOverlay" || homePath === undefined) return launchArgs;
  const source = path.join(homePath, ".tmp", "bundled-marketplaces", BUNDLED_MARKETPLACE);
  const setting = `marketplaces.${BUNDLED_MARKETPLACE}.source=${JSON.stringify(source)}`;
  const override = `-c ${quoteCliArg(setting)}`;
  // User launch args come last so an explicit source still wins.
  return launchArgs.length > 0 ? `${override} ${launchArgs}` : override;
}

const CodexShadowHomeContext = {
  sharedHomePath: Schema.String,
  effectiveHomePath: Schema.String,
};

export class CodexShadowHomeFileSystemError extends Schema.TaggedError<CodexShadowHomeFileSystemError>()(
  "CodexShadowHomeFileSystemError",
  {
    ...CodexShadowHomeContext,
    operation: Schema.Literals(["readLink", "makeDirectory", "readDirectory", "remove", "symlink"]),
    path: Schema.String,
    targetPath: Schema.optional(Schema.String),
    entryName: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    const target = this.targetPath === undefined ? "" : ` to '${this.targetPath}'`;
    return `Codex shadow home filesystem operation '${this.operation}' failed for '${this.path}'${target}.`;
  }
}

export class CodexShadowHomePathConflictError extends Schema.TaggedError<CodexShadowHomePathConflictError>()(
  "CodexShadowHomePathConflictError",
  CodexShadowHomeContext,
) {
  override get message(): string {
    return `Codex shadow home path '${this.effectiveHomePath}' must be different from the shared home path '${this.sharedHomePath}'.`;
  }
}

export class CodexShadowHomeEntryConflictError extends Schema.TaggedError<CodexShadowHomeEntryConflictError>()(
  "CodexShadowHomeEntryConflictError",
  {
    ...CodexShadowHomeContext,
    entryName: Schema.String,
    linkPath: Schema.String,
    targetPath: Schema.String,
  },
) {
  override get message(): string {
    return `Cannot create Codex shadow home entry '${this.entryName}' because '${this.linkPath}' already exists and is not a symlink.`;
  }
}

export class CodexShadowHomePrivateEntrySymlinkError extends Schema.TaggedError<CodexShadowHomePrivateEntrySymlinkError>()(
  "CodexShadowHomePrivateEntrySymlinkError",
  {
    ...CodexShadowHomeContext,
    entryName: Schema.String,
    path: Schema.String,
  },
) {
  override get message(): string {
    return `Codex shadow home private entry '${this.entryName}' at '${this.path}' must be a real file, not a symlink.`;
  }
}

export const CodexShadowHomeError = Schema.Union([
  CodexShadowHomeFileSystemError,
  CodexShadowHomePathConflictError,
  CodexShadowHomeEntryConflictError,
  CodexShadowHomePrivateEntrySymlinkError,
]);
export type CodexShadowHomeError = typeof CodexShadowHomeError.Type;

type LinkState =
  | {
      readonly _tag: "Missing";
    }
  | {
      readonly _tag: "NotSymlink";
    }
  | {
      readonly _tag: "Symlink";
      readonly target: string;
    };

function isNotSymlinkError(error: PlatformError.PlatformError): boolean {
  const cause = error.reason.cause;
  return (
    error.reason._tag === "Unknown" &&
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    cause.code === "EINVAL"
  );
}

const readLinkState = Effect.fn("CodexHomeLayout.readLinkState")(function* (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly sharedHomePath: string;
  readonly effectiveHomePath: string;
  readonly entryName: string;
  readonly linkPath: string;
}): Effect.fn.Return<LinkState, CodexShadowHomeError> {
  return yield* input.fileSystem.readLink(input.linkPath).pipe(
    Effect.map((target): LinkState => ({ _tag: "Symlink", target })),
    Effect.catchTags({
      PlatformError: (cause) => {
        if (cause.reason._tag === "NotFound") {
          return Effect.succeed<LinkState>({ _tag: "Missing" });
        }
        if (isNotSymlinkError(cause)) {
          return Effect.succeed<LinkState>({ _tag: "NotSymlink" });
        }
        return new CodexShadowHomeFileSystemError({
          sharedHomePath: input.sharedHomePath,
          effectiveHomePath: input.effectiveHomePath,
          operation: "readLink",
          path: input.linkPath,
          entryName: input.entryName,
          cause,
        });
      },
    }),
  );
});

const removePrivateSymlink = Effect.fn("CodexHomeLayout.removePrivateSymlink")(function* (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly sharedHomePath: string;
  readonly effectiveHomePath: string;
  readonly entryName: string;
}): Effect.fn.Return<void, CodexShadowHomeError, Path.Path> {
  const path = yield* Path.Path;
  const privatePath = path.join(input.effectiveHomePath, input.entryName);
  const state = yield* readLinkState({
    ...input,
    linkPath: privatePath,
  });
  if (state._tag === "Symlink") {
    yield* input.fileSystem.remove(privatePath).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          new CodexShadowHomeFileSystemError({
            sharedHomePath: input.sharedHomePath,
            effectiveHomePath: input.effectiveHomePath,
            operation: "remove",
            path: privatePath,
            entryName: input.entryName,
            cause,
          }),
      }),
    );
  }
});

const ensureSymlink = Effect.fn("CodexHomeLayout.ensureSymlink")(function* (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly sharedHomePath: string;
  readonly effectiveHomePath: string;
  readonly entryName: string;
}): Effect.fn.Return<void, CodexShadowHomeError, Path.Path> {
  const path = yield* Path.Path;
  const target = path.join(input.sharedHomePath, input.entryName);
  const link = path.join(input.effectiveHomePath, input.entryName);
  const state = yield* readLinkState({
    ...input,
    linkPath: link,
  });

  const createLink = input.fileSystem.symlink(target, link).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        new CodexShadowHomeFileSystemError({
          sharedHomePath: input.sharedHomePath,
          effectiveHomePath: input.effectiveHomePath,
          operation: "symlink",
          path: link,
          targetPath: target,
          entryName: input.entryName,
          cause,
        }),
    }),
    // Windows refuses symlinks without Developer Mode, but a junction needs no privilege.
    // Junctions only link directories on local volumes, so they are only a fallback.
    Effect.catch((error) =>
      Effect.gen(function* () {
        const isDirectory =
          (yield* HostProcess.isWindows) &&
          (yield* input.fileSystem.stat(target).pipe(
            Effect.map((info) => info.type === "Directory"),
            Effect.orElseSucceed(() => false),
          ));
        if (!isDirectory) return yield* error;
        return yield* Effect.tryPromise({
          try: () => NodeFSP.symlink(target, link, "junction"),
          catch: () => error,
        });
      }),
    ),
  );

  if (state._tag === "NotSymlink") {
    if (!REPLACEABLE_SHARED_RUNTIME_ENTRIES.has(input.entryName)) {
      return yield* new CodexShadowHomeEntryConflictError({
        sharedHomePath: input.sharedHomePath,
        effectiveHomePath: input.effectiveHomePath,
        entryName: input.entryName,
        linkPath: link,
        targetPath: target,
      });
    }

    if (input.entryName === "thread-writer-locks") {
      const lockNames = yield* input.fileSystem.readDirectory(link).pipe(
        Effect.catchTags({
          PlatformError: (cause) =>
            new CodexShadowHomeFileSystemError({
              sharedHomePath: input.sharedHomePath,
              effectiveHomePath: input.effectiveHomePath,
              operation: "readDirectory",
              path: link,
              entryName: input.entryName,
              cause,
            }),
        }),
      );
      // Codex deletes a thread lock on release, so one that is left may still guard a live
      // writer. Keep the local directory until a later setup finds none.
      if (lockNames.some((name) => name.endsWith(".lock") && name !== ".coordination.lock")) {
        return yield* Effect.logWarning(
          "Codex shadow home still has thread writer locks; it will share them on a later setup.",
          { path: link },
        );
      }
    }

    yield* input.fileSystem.remove(link, { recursive: true }).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          new CodexShadowHomeFileSystemError({
            sharedHomePath: input.sharedHomePath,
            effectiveHomePath: input.effectiveHomePath,
            operation: "remove",
            path: link,
            entryName: input.entryName,
            cause,
          }),
      }),
    );
    return yield* createLink;
  }

  if (state._tag === "Missing") {
    return yield* createLink;
  }

  const resolvedExisting = path.resolve(path.dirname(link), state.target);
  if (resolvedExisting !== target) {
    yield* input.fileSystem.remove(link).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          new CodexShadowHomeFileSystemError({
            sharedHomePath: input.sharedHomePath,
            effectiveHomePath: input.effectiveHomePath,
            operation: "remove",
            path: link,
            entryName: input.entryName,
            cause,
          }),
      }),
    );
    yield* createLink;
  }
});

const ensureShadowAuthIsPrivate = Effect.fn("CodexHomeLayout.ensureShadowAuthIsPrivate")(
  function* (input: {
    readonly fileSystem: FileSystem.FileSystem;
    readonly sharedHomePath: string;
    readonly effectiveHomePath: string;
  }): Effect.fn.Return<void, CodexShadowHomeError, Path.Path> {
    const path = yield* Path.Path;
    const entryName = "auth.json";
    const authPath = path.join(input.effectiveHomePath, entryName);
    const state = yield* readLinkState({
      ...input,
      entryName,
      linkPath: authPath,
    });
    if (state._tag === "Symlink") {
      return yield* new CodexShadowHomePrivateEntrySymlinkError({
        sharedHomePath: input.sharedHomePath,
        effectiveHomePath: input.effectiveHomePath,
        entryName,
        path: authPath,
      });
    }
  },
);

export const materializeCodexShadowHome = Effect.fn("materializeCodexShadowHome")(function* (
  layout: CodexHomeLayout,
) {
  if (layout.mode !== "authOverlay") return;
  const effectiveHomePath = layout.effectiveHomePath;
  if (!effectiveHomePath) return;
  if (layout.sharedHomePath === effectiveHomePath) {
    return yield* new CodexShadowHomePathConflictError({
      sharedHomePath: layout.sharedHomePath,
      effectiveHomePath,
    });
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const makeDirectory = (directoryPath: string) =>
    fileSystem.makeDirectory(directoryPath, { recursive: true }).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          new CodexShadowHomeFileSystemError({
            sharedHomePath: layout.sharedHomePath,
            effectiveHomePath,
            operation: "makeDirectory",
            path: directoryPath,
            cause,
          }),
      }),
    );

  yield* Effect.all(
    [
      makeDirectory(layout.sharedHomePath),
      makeDirectory(effectiveHomePath),
      ...KNOWN_SHARED_DIRECTORIES.map((directory) =>
        makeDirectory(path.join(layout.sharedHomePath, directory)),
      ),
    ],
    { concurrency: "unbounded" },
  );

  const readDirectoryEntries = (directoryPath: string) =>
    fileSystem.readDirectory(directoryPath).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          new CodexShadowHomeFileSystemError({
            sharedHomePath: layout.sharedHomePath,
            effectiveHomePath,
            operation: "readDirectory",
            path: directoryPath,
            cause,
          }),
      }),
    );

  const [sharedEntryNames, shadowEntryNames] = yield* Effect.all(
    [readDirectoryEntries(layout.sharedHomePath), readDirectoryEntries(effectiveHomePath)],
    { concurrency: "unbounded" },
  );
  const entries = new Set<string>(KNOWN_SHARED_DIRECTORIES);
  for (const entryName of sharedEntryNames) {
    if (!isPrivateEntryName(entryName) && !SHADOW_LOCAL_ENTRY_NAMES.has(entryName)) {
      entries.add(entryName);
    }
  }

  yield* Effect.forEach(
    shadowEntryNames,
    (entryName) =>
      entryName !== "auth.json" && isPrivateEntryName(entryName)
        ? removePrivateSymlink({
            fileSystem,
            sharedHomePath: layout.sharedHomePath,
            effectiveHomePath,
            entryName,
          })
        : Effect.void,
    { discard: true },
  );

  const isWindows = yield* HostProcess.isWindows;
  yield* Effect.forEach(
    entries,
    (entryName) => {
      if (isPrivateEntryName(entryName)) {
        return Effect.void;
      }
      const linked = ensureSymlink({
        fileSystem,
        sharedHomePath: layout.sharedHomePath,
        effectiveHomePath,
        entryName,
      });
      // Without Developer Mode, Windows refuses to symlink a file, and Codex then creates its own
      // copy in the shadow home. Either way the entry stays local instead of disabling the provider.
      return isWindows && !KNOWN_SHARED_DIRECTORY_NAMES.has(entryName)
        ? linked.pipe(
            Effect.catchIf(
              (error) =>
                error._tag === "CodexShadowHomeEntryConflictError" ||
                (error._tag === "CodexShadowHomeFileSystemError" && error.operation === "symlink"),
              (error) =>
                Effect.logDebug("Codex shadow home entry is not shared.", {
                  entryName,
                  detail: error.message,
                }),
            ),
          )
        : linked;
    },
    { discard: true },
  );

  yield* ensureShadowAuthIsPrivate({
    fileSystem,
    sharedHomePath: layout.sharedHomePath,
    effectiveHomePath,
  });
});

export function codexContinuationIdentity(layout: CodexHomeLayout) {
  return {
    driverKind: ProviderDriverKind.make("codex"),
    continuationKey: layout.continuationKey,
  };
}

const UNATTENDED_CODEX_AUTH_FILES = ["auth.json", "auth.lock", "auth.json.lock"] as const;
const CODEX_AUTH_KEYRING_SERVICE = "Codex Auth";
const UNATTENDED_CODEX_CONFIG =
  '# Isolated unattended Codex configuration.\ncli_auth_credentials_store = "file"\n';
const warnCodexUnattendedTempLeftovers = Effect.logWarning(
  "Could not remove leftover unattended Codex runtime temp files.",
);
const requireExternal = NodeModule.createRequire(import.meta.url);

type CodexAuthCredentialsStoreMode = "file" | "keyring" | "auto";

/**
 * Computes Codex's native OS keyring account key for a canonical `CODEX_HOME` path
 * (`codex-rs/login/src/auth/storage.rs`: `"cli|" + sha256(canonicalPath).hex[0..16]`).
 */
export function codexAuthKeyringKey(canonicalHomePath: string): string {
  const hash = NodeCrypto.createHash("sha256").update(canonicalHomePath, "utf8").digest("hex");
  return `cli|${hash.slice(0, 16)}`;
}

/**
 * Reads only the top-level `cli_auth_credentials_store` mode from a source `config.toml`
 * without parsing or inheriting any other user configuration.
 */
function parseCodexCredentialsStoreMode(
  configToml: string,
): CodexAuthCredentialsStoreMode | undefined {
  for (const rawLine of configToml.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("[")) break;
    const match =
      /^cli_auth_credentials_store\s*=\s*(?:"(file|keyring|auto)"|'(file|keyring|auto)')\s*(?:#.*)?$/u.exec(
        trimmed,
      );
    if (match !== null) {
      return (match[1] ?? match[2]) as CodexAuthCredentialsStoreMode;
    }
  }
  return undefined;
}

const CodexAuthPayload = Schema.Struct({
  OPENAI_API_KEY: Schema.optional(Schema.NullOr(Schema.String)),
  tokens: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        access_token: Schema.optional(Schema.NullOr(Schema.String)),
        refresh_token: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
  last_refresh: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeCodexAuthPayload = Schema.decodeUnknownOption(Schema.fromJsonString(CodexAuthPayload));

function hasCodexAuthCredentials(payload: typeof CodexAuthPayload.Type): boolean {
  if (typeof payload.OPENAI_API_KEY === "string" && payload.OPENAI_API_KEY.trim().length > 0) {
    return true;
  }
  const tokens = payload.tokens;
  if (tokens === null || tokens === undefined) return false;
  return (
    (typeof tokens.refresh_token === "string" && tokens.refresh_token.trim().length > 0) ||
    (typeof tokens.access_token === "string" && tokens.access_token.trim().length > 0)
  );
}

function codexAuthLastRefreshMs(payload: string): number | undefined {
  const parsed = decodeCodexAuthPayload(payload);
  if (Option.isNone(parsed)) return undefined;
  const raw = parsed.value.last_refresh;
  if (typeof raw !== "string" || raw.trim().length === 0) return undefined;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : undefined;
}

interface OptionalKeyringModule {
  readonly AsyncEntry: new (
    service: string,
    account: string,
  ) => {
    getPassword(): Promise<string | null>;
    setPassword(secret: string): Promise<void>;
  };
}

const readCodexKeyringPassword = (input: {
  readonly service: string;
  readonly account: string;
}): Effect.Effect<string | undefined> =>
  Effect.tryPromise({
    try: async () => {
      const keyring = requireExternal("@napi-rs/keyring") as OptionalKeyringModule;
      const secret = await new keyring.AsyncEntry(input.service, input.account).getPassword();
      return secret && secret.trim().length > 0 ? secret : undefined;
    },
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined));

const writeCodexKeyringPassword = (input: {
  readonly service: string;
  readonly account: string;
  readonly secret: string;
}): Effect.Effect<void> =>
  Effect.tryPromise({
    try: async () => {
      const keyring = requireExternal("@napi-rs/keyring") as OptionalKeyringModule;
      await new keyring.AsyncEntry(input.service, input.account).setPassword(input.secret);
    },
    catch: () => undefined,
  }).pipe(
    Effect.catch(() =>
      Effect.logWarning("Could not write refreshed unattended Codex credentials to keyring."),
    ),
  );

export function codexUnattendedTempRoot(
  path: Path.Path,
  stateDir: string,
  instanceId: string,
): string {
  return path.join(stateDir, "codex-unattended-tmp", encodeURIComponent(instanceId));
}

export function resolveCodexSourceHomePath(input: {
  readonly path: Path.Path;
  readonly homeDirectory: string;
  readonly settingsHomePath?: string;
  readonly environmentCodexHome?: string;
}): string {
  const configured = input.settingsHomePath?.trim() || input.environmentCodexHome?.trim();
  return resolveHomePath(input.path, input.homeDirectory, configured);
}

/**
 * Builds a scoped `0o700` `CODEX_HOME` for unattended runs: preserves file or keyring auth with
 * `cli_auth_credentials_store = "file"`, excluding user config, `AGENTS.md`, skills, and MCPs.
 */
export const prepareUnattendedCodexHome = Effect.fn("CodexHomeLayout.prepareUnattendedCodexHome")(
  function* (input: {
    readonly sourceHomePath: string;
    readonly runtimeTempRoot: string;
    readonly readKeyringSecret?: (entry: {
      readonly service: string;
      readonly account: string;
    }) => Effect.Effect<string | undefined>;
    readonly writeKeyringSecret?: (entry: {
      readonly service: string;
      readonly account: string;
      readonly secret: string;
    }) => Effect.Effect<void>;
  }): Effect.fn.Return<
    string,
    PlatformError.PlatformError,
    FileSystem.FileSystem | Path.Path | Scope.Scope
  > {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const readKeyring = input.readKeyringSecret ?? readCodexKeyringPassword;
    const writeKeyring = input.writeKeyringSecret ?? writeCodexKeyringPassword;

    yield* fileSystem.makeDirectory(input.runtimeTempRoot, { recursive: true, mode: 0o700 });
    if (platform !== "win32") {
      yield* fileSystem.chmod(input.runtimeTempRoot, 0o700);
    }

    let keyringSyncState:
      | {
          readonly account: string;
          readonly authPath: string;
          readonly initialPayload: string;
        }
      | undefined;

    const syncRotatedKeyringAuth = Effect.gen(function* () {
      if (keyringSyncState === undefined) return;
      const { account, authPath, initialPayload } = keyringSyncState;
      const updatedPayload = yield* fileSystem
        .readFileString(authPath)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (
        updatedPayload === undefined ||
        updatedPayload.trim().length === 0 ||
        updatedPayload === initialPayload
      ) {
        return;
      }
      const decodedUpdated = decodeCodexAuthPayload(updatedPayload);
      if (Option.isNone(decodedUpdated) || !hasCodexAuthCredentials(decodedUpdated.value)) {
        return;
      }
      const currentKeyring = yield* readKeyring({
        service: CODEX_AUTH_KEYRING_SERVICE,
        account,
      });
      const currentRefreshMs =
        currentKeyring === undefined ? undefined : codexAuthLastRefreshMs(currentKeyring);
      const updatedRefreshMs = codexAuthLastRefreshMs(updatedPayload);
      const shouldWriteBack =
        currentKeyring === undefined ||
        currentKeyring === initialPayload ||
        (updatedRefreshMs !== undefined &&
          currentRefreshMs !== undefined &&
          updatedRefreshMs > currentRefreshMs);
      if (!shouldWriteBack) {
        yield* Effect.logDebug(
          "Skipped unattended Codex keyring write-back because keyring was updated concurrently.",
        );
        return;
      }
      yield* writeKeyring({
        service: CODEX_AUTH_KEYRING_SERVICE,
        account,
        secret: updatedPayload,
      });
    });

    const runDirectory = yield* Effect.acquireRelease(
      fileSystem.makeTempDirectory({ directory: input.runtimeTempRoot, prefix: "run-" }),
      (directory) =>
        syncRotatedKeyringAuth.pipe(
          Effect.ensuring(
            fileSystem
              .remove(directory, { recursive: true, force: true })
              .pipe(
                Effect.catch(() =>
                  Effect.logWarning("Could not remove an unattended Codex runtime temp directory."),
                ),
              ),
          ),
        ),
    );
    const codexHome = path.join(runDirectory, "unattended-codex-home");
    yield* fileSystem.makeDirectory(codexHome, { recursive: true, mode: 0o700 });
    if (platform !== "win32") {
      yield* fileSystem.chmod(codexHome, 0o700);
    }

    const sourceAuthPath = path.join(input.sourceHomePath, "auth.json");
    const sourceAuthExists = yield* fileSystem
      .exists(sourceAuthPath)
      .pipe(Effect.orElseSucceed(() => false));
    const sourceConfigToml = yield* fileSystem
      .readFileString(path.join(input.sourceHomePath, "config.toml"))
      .pipe(Effect.orElseSucceed(() => ""));
    const storeMode = parseCodexCredentialsStoreMode(sourceConfigToml);

    let materializedFromKeyring = false;
    if (
      storeMode !== "file" &&
      (storeMode === "keyring" || storeMode === "auto" || !sourceAuthExists)
    ) {
      const canonicalSourceHome = yield* fileSystem
        .realPath(input.sourceHomePath)
        .pipe(Effect.orElseSucceed(() => path.resolve(input.sourceHomePath)));
      const account = codexAuthKeyringKey(canonicalSourceHome);
      const keyringSecret = yield* readKeyring({
        service: CODEX_AUTH_KEYRING_SERVICE,
        account,
      });
      if (keyringSecret !== undefined && keyringSecret.trim().length > 0) {
        const targetAuthPath = path.join(codexHome, "auth.json");
        yield* fileSystem.writeFileString(targetAuthPath, keyringSecret);
        if (platform !== "win32") {
          yield* fileSystem.chmod(targetAuthPath, 0o600);
        }
        keyringSyncState = {
          account,
          authPath: targetAuthPath,
          initialPayload: keyringSecret,
        };
        materializedFromKeyring = true;
      }
    }

    if (!materializedFromKeyring && sourceAuthExists) {
      for (const name of UNATTENDED_CODEX_AUTH_FILES) {
        const source = path.join(input.sourceHomePath, name);
        const target = path.join(codexHome, name);
        if (!(yield* fileSystem.exists(source).pipe(Effect.orElseSucceed(() => false)))) {
          continue;
        }
        if (platform === "win32") {
          yield* fileSystem.copyFile(source, target);
        } else {
          yield* fileSystem.symlink(source, target);
        }
      }
    }

    const configPath = path.join(codexHome, "config.toml");
    yield* fileSystem.writeFileString(configPath, UNATTENDED_CODEX_CONFIG);
    if (platform !== "win32") {
      yield* fileSystem.chmod(configPath, 0o600);
    }

    return codexHome;
  },
);

/**
 * Moves leftover unattended Codex runtime temp directories aside at driver startup and returns a
 * background cleanup effect so prior crash leftovers never accumulate.
 */
export const retireCodexUnattendedTempDirs = Effect.fn(
  "CodexHomeLayout.retireCodexUnattendedTempDirs",
)(
  function* (tempRoot: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = path.dirname(tempRoot);
    const prefix = `${path.basename(tempRoot)}.old-`;
    if (yield* fs.exists(tempRoot)) {
      yield* fs.makeTempDirectory({ directory: parent, prefix }).pipe(
        Effect.flatMap((retired) => fs.rename(tempRoot, path.join(retired, "runtime"))),
        Effect.catch(() => fs.remove(tempRoot, { recursive: true, force: true })),
      );
    }
    const entries = yield* fs.readDirectory(parent).pipe(Effect.orElseSucceed(() => []));
    return Effect.forEach(
      entries.filter((entry) => entry.startsWith(prefix)),
      (entry) =>
        fs
          .remove(path.join(parent, entry), { recursive: true, force: true })
          .pipe(Effect.catch(() => warnCodexUnattendedTempLeftovers)),
      { discard: true },
    );
  },
  Effect.catch(() => warnCodexUnattendedTempLeftovers.pipe(Effect.as(Effect.void))),
);
