// oxlint-disable-next-line effecttsgo/node-builtin-import -- Synchronous SHA-256 matches Codex's keyring key derivation without expanding Effect requirements.
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { isProcessAlive } from "../../serverRuntimeState.ts";

const UNATTENDED_CODEX_AUTH_FILES = ["auth.json", "auth.lock", "auth.json.lock"] as const;
const CODEX_AUTH_KEYRING_SERVICE = "Codex Auth";
const UNATTENDED_CODEX_CONFIG =
  '# Isolated unattended Codex configuration.\ncli_auth_credentials_store = "file"\n';
const warnCodexUnattendedTempLeftovers = Effect.logWarning(
  "Could not remove leftover unattended Codex runtime temp files.",
);
const requireExternal = NodeModule.createRequire(import.meta.url);

type CodexAuthCredentialsStoreMode = "file" | "keyring" | "auto";

function resolveHomePath(path: Path.Path, home: string, value: string | undefined): string {
  const expanded =
    value && value.trim().length > 0 ? expandHomePath(value, home) : path.join(home, ".codex");
  return path.resolve(expanded);
}

/**
 * Computes Codex's native OS keyring account key for a canonical `CODEX_HOME` path
 * (`codex-rs/login/src/auth/storage.rs`: `"cli|" + sha256(canonicalPath).hex[0..16]`).
 */
export function codexAuthKeyringKey(canonicalHomePath: string): string {
  const hash = NodeCrypto.createHash("sha256").update(canonicalHomePath, "utf8").digest("hex");
  return `cli|${hash.slice(0, 16)}`;
}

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
  return path.join(
    stateDir,
    "codex-unattended-tmp",
    `owner-${process.pid}-${encodeURIComponent(instanceId)}`,
  );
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
    /** Null creates an empty personal home without any source auth or keyring access. */
    readonly sourceHomePath: string | null;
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

    const { sourceHomePath } = input;
    if (sourceHomePath === null) {
      yield* fileSystem.writeFileString(
        path.join(codexHome, "config.toml"),
        'cli_auth_credentials_store = "file"\nforced_login_method = "chatgpt"\n',
        { flag: "wx", mode: 0o600 },
      );
      return codexHome;
    }

    const sourceAuthPath = path.join(sourceHomePath, "auth.json");
    const sourceAuthExists = yield* fileSystem
      .exists(sourceAuthPath)
      .pipe(Effect.orElseSucceed(() => false));
    const sourceConfigToml = yield* fileSystem
      .readFileString(path.join(sourceHomePath, "config.toml"))
      .pipe(Effect.orElseSucceed(() => ""));
    const storeMode = parseCodexCredentialsStoreMode(sourceConfigToml);

    let materializedFromKeyring = false;
    if (
      storeMode !== "file" &&
      (storeMode === "keyring" || storeMode === "auto" || !sourceAuthExists)
    ) {
      const canonicalSourceHome = yield* fileSystem
        .realPath(sourceHomePath)
        .pipe(Effect.orElseSucceed(() => path.resolve(sourceHomePath)));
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
        const source = path.join(sourceHomePath, name);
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
 * Moves leftover unattended Codex runtime temp directories aside and returns a background cleanup
 * effect so prior crash leftovers never accumulate.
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

/**
 * Single deferred server boot sweep retiring all stale per-instance unattended Codex temp
 * directories under `${stateDir}/codex-unattended-tmp/*` without stalling driver init.
 */
export const retireAllCodexUnattendedTempDirs = Effect.fn(
  "CodexHomeLayout.retireAllCodexUnattendedTempDirs",
)(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = path.join(stateDir, "codex-unattended-tmp");
  if (!(yield* fs.exists(baseDir).pipe(Effect.orElseSucceed(() => false)))) {
    return;
  }
  const entries = yield* fs.readDirectory(baseDir).pipe(Effect.orElseSucceed(() => []));
  for (const entry of entries) {
    // The sweep may run after a provider starts. Never rename a live owner's root,
    // even when its instance name contains the legacy ".old-" marker.
    const owner = /^owner-(\d+)-/u.exec(entry);
    if (owner && isProcessAlive(Number(owner[1]))) continue;
    yield* fs
      .remove(path.join(baseDir, entry), { recursive: true, force: true })
      .pipe(Effect.catch(() => warnCodexUnattendedTempLeftovers));
  }
});
