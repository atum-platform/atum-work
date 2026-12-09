import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import { CodexSettings } from "@t3tools/contracts";
import {
  CodexShadowHomeEntryConflictError,
  CodexShadowHomePathConflictError,
  codexAuthKeyringKey,
  materializeCodexShadowHome,
  prepareUnattendedCodexHome,
  resolveCodexHomeLayout,
  retireCodexUnattendedTempDirs,
} from "./CodexHomeLayout.ts";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
const decodeCodexSettingsValue = Schema.decodeSync(CodexSettings);

const decodeCodexSettings = (input: {
  readonly enabled?: boolean;
  readonly homePath?: string;
  readonly shadowHomePath?: string;
  readonly customModels?: readonly string[];
  readonly binaryPath?: string;
}): CodexSettings => decodeCodexSettingsValue(input);

const makeTempDir = Effect.fn("CodexHomeLayout.test.makeTempDir")(function* (prefix: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({ prefix });
});

const writeTextFile = Effect.fn("CodexHomeLayout.test.writeTextFile")(function* (
  filePath: string,
  contents: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.makeDirectory(path.dirname(filePath), { recursive: true });
  yield* fileSystem.writeFileString(filePath, contents);
});

it.layer(NodeServices.layer)("CodexHomeLayout", (it) => {
  describe("resolveCodexHomeLayout", () => {
    it.effect("uses the shared home for continuation and the shadow home for runtime", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const sharedHome = yield* makeTempDir("t3code-codex-shared-");
        const shadowRoot = yield* makeTempDir("t3code-codex-shadow-root-");
        const shadowHome = path.join(shadowRoot, "shadow");

        const layout = yield* resolveCodexHomeLayout(
          decodeCodexSettings({
            homePath: sharedHome,
            shadowHomePath: shadowHome,
          }),
        );

        expect(layout).toMatchObject({
          mode: "authOverlay",
          sharedHomePath: sharedHome,
          effectiveHomePath: shadowHome,
          continuationKey: `codex:home:${sharedHome}`,
        });
      }),
    );
  });

  describe("materializeCodexShadowHome", () => {
    it.effect.skipIf(!symlinksSupported)(
      "keeps Finder metadata local across repeated shadow home setup",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const sharedHome = yield* makeTempDir("t3code-codex-shared-");
          const shadowHome = yield* makeTempDir("t3code-codex-shadow-");
          const sharedMetadata = path.join(sharedHome, ".DS_Store");
          const shadowMetadata = path.join(shadowHome, ".DS_Store");

          yield* writeTextFile(sharedMetadata, "shared Finder metadata");
          yield* writeTextFile(shadowMetadata, "shadow Finder metadata");
          yield* writeTextFile(path.join(shadowHome, "auth.json"), '{"shadow":true}\n');
          const layout = yield* resolveCodexHomeLayout(
            decodeCodexSettings({ homePath: sharedHome, shadowHomePath: shadowHome }),
          );

          yield* materializeCodexShadowHome(layout);
          expect(yield* fileSystem.readFileString(shadowMetadata)).toBe("shadow Finder metadata");
          yield* fileSystem.remove(shadowMetadata);
          yield* materializeCodexShadowHome(layout);
          expect(yield* fileSystem.exists(shadowMetadata)).toBe(false);

          yield* writeTextFile(shadowMetadata, "shadow Finder metadata");
          yield* materializeCodexShadowHome(layout);
          yield* materializeCodexShadowHome(layout);

          expect(yield* fileSystem.readFileString(sharedMetadata)).toBe("shared Finder metadata");
          expect(yield* fileSystem.readFileString(shadowMetadata)).toBe("shadow Finder metadata");
          expect(yield* fileSystem.readFileString(path.join(shadowHome, "auth.json"))).toBe(
            '{"shadow":true}\n',
          );
          expect(yield* fileSystem.readLink(path.join(shadowHome, "sessions"))).toBe(
            path.join(sharedHome, "sessions"),
          );
        }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "materializes a shadow home with shared state links and private auth",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const sharedHome = yield* makeTempDir("t3code-codex-shared-");
          const shadowRoot = yield* makeTempDir("t3code-codex-shadow-root-");
          const shadowHome = path.join(shadowRoot, "shadow");

          yield* fileSystem.makeDirectory(path.join(sharedHome, "sessions"));
          yield* writeTextFile(path.join(sharedHome, "config.toml"), 'model = "gpt-5-codex"\n');
          yield* writeTextFile(
            path.join(sharedHome, "models_cache.json"),
            '{"models":["shared"]}\n',
          );
          yield* writeTextFile(path.join(sharedHome, "auth.json"), '{"shared":true}\n');
          yield* writeTextFile(path.join(sharedHome, "auth.lock"), "");
          yield* fileSystem.makeDirectory(shadowHome, { recursive: true });
          yield* writeTextFile(path.join(shadowHome, "auth.json"), '{"shadow":true}\n');
          yield* writeTextFile(path.join(shadowHome, "auth.lock"), "");
          yield* fileSystem.symlink(
            path.join(sharedHome, "models_cache.json"),
            path.join(shadowHome, "models_cache.json"),
          );

          const layout = yield* resolveCodexHomeLayout(
            decodeCodexSettings({
              homePath: sharedHome,
              shadowHomePath: shadowHome,
            }),
          );

          yield* materializeCodexShadowHome(layout);

          const sessionsTarget = yield* fileSystem.readLink(path.join(shadowHome, "sessions"));
          const configTarget = yield* fileSystem.readLink(path.join(shadowHome, "config.toml"));
          const mcpOauthLocksTarget = yield* fileSystem.readLink(
            path.join(shadowHome, "mcp-oauth-locks"),
          );
          const modelsCacheExists = yield* fileSystem.exists(
            path.join(shadowHome, "models_cache.json"),
          );
          const authLinkResult = yield* fileSystem
            .readLink(path.join(shadowHome, "auth.json"))
            .pipe(Effect.result);
          const authContents = yield* fileSystem.readFileString(path.join(shadowHome, "auth.json"));
          const authLockLinkResult = yield* fileSystem
            .readLink(path.join(shadowHome, "auth.lock"))
            .pipe(Effect.result);

          expect(sessionsTarget).toBe(path.join(sharedHome, "sessions"));
          expect(configTarget).toBe(path.join(sharedHome, "config.toml"));
          expect(mcpOauthLocksTarget).toBe(path.join(sharedHome, "mcp-oauth-locks"));
          expect(modelsCacheExists).toBe(false);
          expect(authLinkResult._tag).toBe("Failure");
          expect(authContents).toContain("shadow");
          expect(authLockLinkResult._tag).toBe("Failure");
        }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "replaces a Codex-created local sqlite maintenance lock with the shared lock",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const sharedHome = yield* makeTempDir("t3code-codex-shared-");
          const shadowRoot = yield* makeTempDir("t3code-codex-shadow-root-");
          const shadowHome = path.join(shadowRoot, "shadow");
          const sharedLock = path.join(sharedHome, ".sqlite-maintenance.lock");
          const shadowLock = path.join(shadowHome, ".sqlite-maintenance.lock");

          yield* writeTextFile(sharedLock, "");
          yield* writeTextFile(shadowLock, "");

          const layout = yield* resolveCodexHomeLayout(
            decodeCodexSettings({
              homePath: sharedHome,
              shadowHomePath: shadowHome,
            }),
          );

          yield* materializeCodexShadowHome(layout);

          expect(yield* fileSystem.readLink(shadowLock)).toBe(sharedLock);
        }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "replaces Codex-created local MCP OAuth locks with the shared lock directory",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const sharedHome = yield* makeTempDir("t3code-codex-shared-");
          const shadowRoot = yield* makeTempDir("t3code-codex-shadow-root-");
          const shadowHome = path.join(shadowRoot, "shadow");
          const sharedLocks = path.join(sharedHome, "mcp-oauth-locks");
          const shadowLocks = path.join(shadowHome, "mcp-oauth-locks");

          yield* writeTextFile(path.join(sharedLocks, "file-store.lock"), "");
          yield* writeTextFile(path.join(shadowLocks, "file-store.lock"), "");

          const layout = yield* resolveCodexHomeLayout(
            decodeCodexSettings({
              homePath: sharedHome,
              shadowHomePath: shadowHome,
            }),
          );

          yield* materializeCodexShadowHome(layout);

          const locksTarget = yield* fileSystem.readLink(shadowLocks);
          const sharedLockExists = yield* fileSystem.exists(
            path.join(sharedLocks, "file-store.lock"),
          );

          expect(locksTarget).toBe(sharedLocks);
          expect(sharedLockExists).toBe(true);
        }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "shares local thread writer locks once no writer still holds one",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const sharedHome = yield* makeTempDir("t3code-codex-shared-");
          const shadowRoot = yield* makeTempDir("t3code-codex-shadow-root-");
          const shadowHome = path.join(shadowRoot, "shadow");
          const shadowLocks = path.join(shadowHome, "thread-writer-locks");
          const threadLock = path.join(shadowLocks, "019a0000-0000-7000-8000-000000000000.lock");

          yield* writeTextFile(path.join(shadowLocks, ".coordination.lock"), "");
          yield* writeTextFile(path.join(shadowLocks, ".DS_Store"), "");
          yield* writeTextFile(threadLock, "");

          const layout = yield* resolveCodexHomeLayout(
            decodeCodexSettings({
              homePath: sharedHome,
              shadowHomePath: shadowHome,
            }),
          );

          yield* materializeCodexShadowHome(layout);
          expect(yield* fileSystem.exists(threadLock)).toBe(true);

          yield* fileSystem.remove(threadLock);
          yield* materializeCodexShadowHome(layout);
          expect(yield* fileSystem.readLink(shadowLocks)).toBe(
            path.join(sharedHome, "thread-writer-locks"),
          );
        }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "accepts Codex-created shadow-local runtime directories",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const sharedHome = yield* makeTempDir("t3code-codex-shared-");
          const shadowRoot = yield* makeTempDir("t3code-codex-shadow-root-");
          const shadowHome = path.join(shadowRoot, "shadow");

          yield* fileSystem.makeDirectory(path.join(sharedHome, "log"));
          yield* fileSystem.makeDirectory(path.join(sharedHome, "memories"));
          yield* fileSystem.makeDirectory(path.join(sharedHome, "tmp"));
          yield* writeTextFile(path.join(sharedHome, "config.toml"), 'model = "gpt-5-codex"\n');
          yield* writeTextFile(path.join(shadowHome, "auth.json"), '{"shadow":true}\n');
          yield* fileSystem.makeDirectory(path.join(shadowHome, "log"), { recursive: true });
          yield* fileSystem.makeDirectory(path.join(shadowHome, "memories"), { recursive: true });
          yield* fileSystem.makeDirectory(path.join(shadowHome, "tmp"), { recursive: true });

          const layout = yield* resolveCodexHomeLayout(
            decodeCodexSettings({
              homePath: sharedHome,
              shadowHomePath: shadowHome,
            }),
          );

          yield* materializeCodexShadowHome(layout);

          const configTarget = yield* fileSystem.readLink(path.join(shadowHome, "config.toml"));
          const logLinkResult = yield* fileSystem
            .readLink(path.join(shadowHome, "log"))
            .pipe(Effect.result);
          const memoriesLinkResult = yield* fileSystem
            .readLink(path.join(shadowHome, "memories"))
            .pipe(Effect.result);
          const tmpLinkResult = yield* fileSystem
            .readLink(path.join(shadowHome, "tmp"))
            .pipe(Effect.result);

          expect(configTarget).toBe(path.join(sharedHome, "config.toml"));
          expect(logLinkResult._tag).toBe("Failure");
          expect(memoriesLinkResult._tag).toBe("Failure");
          expect(tmpLinkResult._tag).toBe("Failure");
        }),
    );

    it.effect("rejects shadow homes that point at the shared home", () =>
      Effect.gen(function* () {
        const sharedHome = yield* makeTempDir("t3code-codex-shared-");
        const layout = yield* resolveCodexHomeLayout(
          decodeCodexSettings({
            homePath: sharedHome,
            shadowHomePath: sharedHome,
          }),
        );

        const error = yield* materializeCodexShadowHome(layout).pipe(Effect.flip);

        expect(error).toBeInstanceOf(CodexShadowHomePathConflictError);
        expect(error).toMatchObject({
          sharedHomePath: sharedHome,
          effectiveHomePath: sharedHome,
        });
        expect(error.message).toBe(
          `Codex shadow home path '${sharedHome}' must be different from the shared home path '${sharedHome}'.`,
        );
      }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "rejects shared entries that already exist in the shadow home as real files",
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const sharedHome = yield* makeTempDir("t3code-codex-shared-");
          const shadowRoot = yield* makeTempDir("t3code-codex-shadow-root-");
          const shadowHome = path.join(shadowRoot, "shadow");
          yield* writeTextFile(path.join(sharedHome, "config.toml"), 'model = "gpt-5-codex"\n');
          yield* writeTextFile(path.join(shadowHome, "config.toml"), 'model = "local"\n');

          const layout = yield* resolveCodexHomeLayout(
            decodeCodexSettings({
              homePath: sharedHome,
              shadowHomePath: shadowHome,
            }),
          );

          const error = yield* materializeCodexShadowHome(layout).pipe(Effect.flip);

          expect(error).toBeInstanceOf(CodexShadowHomeEntryConflictError);
          expect(error).toMatchObject({
            sharedHomePath: sharedHome,
            effectiveHomePath: shadowHome,
            entryName: "config.toml",
            linkPath: path.join(shadowHome, "config.toml"),
            targetPath: path.join(sharedHome, "config.toml"),
          });
          expect(error.message).toBe(
            `Cannot create Codex shadow home entry 'config.toml' because '${path.join(shadowHome, "config.toml")}' already exists and is not a symlink.`,
          );
        }),
    );

    it.effect(
      "builds a scoped ephemeral unattended CODEX_HOME with auth links only and cleans up on close",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const sourceHome = yield* makeTempDir("t3code-codex-unattended-src-");
          const runtimeTempRoot = yield* makeTempDir("t3code-codex-unattended-tmp-");

          yield* writeTextFile(
            path.join(sourceHome, "auth.json"),
            '{"access_token":"synthetic"}\n',
          );
          yield* writeTextFile(path.join(sourceHome, "auth.lock"), "lock");
          yield* writeTextFile(
            path.join(sourceHome, "config.toml"),
            '[mcp_servers.atum-agent-tools]\ncommand = "/bin/echo"\nenabled = false\n[mcp_servers.leaked]\ncommand = "/bin/true"\n',
          );
          yield* writeTextFile(path.join(sourceHome, "AGENTS.md"), "global user instructions\n");
          yield* writeTextFile(path.join(sourceHome, "skills", "custom", "SKILL.md"), "skill\n");

          const runScope = yield* Scope.make();
          const keyringLookups: Array<{ readonly service: string; readonly account: string }> = [];
          const isolatedHome = yield* prepareUnattendedCodexHome({
            sourceHomePath: sourceHome,
            runtimeTempRoot,
            readKeyringSecret: (entry) =>
              Effect.sync(() => {
                keyringLookups.push(entry);
                return undefined;
              }),
          }).pipe(Effect.provideService(Scope.Scope, runScope));

          expect(isolatedHome).not.toBe(sourceHome);
          expect(keyringLookups).toEqual([]);
          expect(yield* fileSystem.readFileString(path.join(isolatedHome, "auth.json"))).toBe(
            '{"access_token":"synthetic"}\n',
          );
          if (symlinksSupported) {
            expect(yield* fileSystem.readLink(path.join(isolatedHome, "auth.json"))).toBe(
              path.join(sourceHome, "auth.json"),
            );
          }
          expect(yield* fileSystem.exists(path.join(isolatedHome, "auth.lock"))).toBe(true);
          expect(yield* fileSystem.readFileString(path.join(isolatedHome, "config.toml"))).toBe(
            '# Isolated unattended Codex configuration.\ncli_auth_credentials_store = "file"\n',
          );
          expect(yield* fileSystem.exists(path.join(isolatedHome, "AGENTS.md"))).toBe(false);
          expect(yield* fileSystem.exists(path.join(isolatedHome, "skills"))).toBe(false);

          yield* Scope.close(runScope, Exit.void);
          expect(yield* fileSystem.exists(isolatedHome)).toBe(false);
          expect(yield* fileSystem.exists(path.dirname(isolatedHome))).toBe(false);
        }),
    );

    it.effect(
      "materializes keyring-backed Codex credentials using canonical source CODEX_HOME and pins file store",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const runtimeTempRoot = yield* makeTempDir("t3code-codex-keyring-tmp-");

          // Case 1: Keyring-backed profile with NO auth.json on disk (accessed through a symlinked home).
          const realSourceHome = yield* makeTempDir("t3code-codex-keyring-real-");
          const canonicalSourceHome = yield* fileSystem.realPath(realSourceHome);
          const linkParent = yield* makeTempDir("t3code-codex-keyring-link-");
          const sourceHomePath = symlinksSupported
            ? path.join(linkParent, "codex-home-link")
            : realSourceHome;
          if (symlinksSupported) {
            yield* fileSystem.symlink(realSourceHome, sourceHomePath);
          }

          const lookups: Array<{ readonly service: string; readonly account: string }> = [];
          const expectedKey = codexAuthKeyringKey(canonicalSourceHome);
          expect(expectedKey).toMatch(/^cli\|[0-9a-f]{16}$/u);

          const keyringScope = yield* Scope.make();
          const isolatedNoFile = yield* prepareUnattendedCodexHome({
            sourceHomePath,
            runtimeTempRoot,
            readKeyringSecret: (entry) =>
              Effect.sync(() => {
                lookups.push(entry);
                return '{"tokens":{"access_token":"from-keyring"}}\n';
              }),
          }).pipe(Effect.provideService(Scope.Scope, keyringScope));

          expect(lookups).toEqual([{ service: "Codex Auth", account: expectedKey }]);
          expect(yield* fileSystem.readFileString(path.join(isolatedNoFile, "auth.json"))).toBe(
            '{"tokens":{"access_token":"from-keyring"}}\n',
          );
          expect(yield* fileSystem.readFileString(path.join(isolatedNoFile, "config.toml"))).toBe(
            '# Isolated unattended Codex configuration.\ncli_auth_credentials_store = "file"\n',
          );
          yield* Scope.close(keyringScope, Exit.void);
          expect(yield* fileSystem.exists(isolatedNoFile)).toBe(false);

          // Case 2: Source config.toml specifies `keyring` or `auto` even when a stale auth.json exists.
          for (const storeMode of ["keyring", "auto"] as const) {
            const modeHome = yield* makeTempDir(`t3code-codex-mode-${storeMode}-`);
            const canonicalModeHome = yield* fileSystem.realPath(modeHome);
            yield* writeTextFile(
              path.join(modeHome, "config.toml"),
              `cli_auth_credentials_store = "${storeMode}"\n[mcp_servers.leaked]\ncommand = "/bin/true"\n`,
            );
            yield* writeTextFile(path.join(modeHome, "auth.json"), '{"stale":true}\n');
            const modeLookups: Array<{ readonly service: string; readonly account: string }> = [];
            const modeScope = yield* Scope.make();
            const isolatedModeHome = yield* prepareUnattendedCodexHome({
              sourceHomePath: modeHome,
              runtimeTempRoot,
              readKeyringSecret: (entry) =>
                Effect.sync(() => {
                  modeLookups.push(entry);
                  return `{"source":"${storeMode}-keyring"}\n`;
                }),
            }).pipe(Effect.provideService(Scope.Scope, modeScope));

            expect(modeLookups).toEqual([
              { service: "Codex Auth", account: codexAuthKeyringKey(canonicalModeHome) },
            ]);
            expect(yield* fileSystem.readFileString(path.join(isolatedModeHome, "auth.json"))).toBe(
              `{"source":"${storeMode}-keyring"}\n`,
            );
            // Source auth.json must stay untouched.
            expect(yield* fileSystem.readFileString(path.join(modeHome, "auth.json"))).toBe(
              '{"stale":true}\n',
            );
            expect(
              yield* fileSystem.readFileString(path.join(isolatedModeHome, "config.toml")),
            ).toBe(
              '# Isolated unattended Codex configuration.\ncli_auth_credentials_store = "file"\n',
            );
            yield* Scope.close(modeScope, Exit.void);
          }

          // Case 3: Explicit `cli_auth_credentials_store = "file"` skips OS keyring even when auth.json is absent.
          const fileOnlyHome = yield* makeTempDir("t3code-codex-file-only-");
          yield* writeTextFile(
            path.join(fileOnlyHome, "config.toml"),
            'cli_auth_credentials_store = "file"\n',
          );
          let fileOnlyKeyringCalled = false;
          const fileOnlyScope = yield* Scope.make();
          const isolatedFileOnly = yield* prepareUnattendedCodexHome({
            sourceHomePath: fileOnlyHome,
            runtimeTempRoot,
            readKeyringSecret: () =>
              Effect.sync(() => {
                fileOnlyKeyringCalled = true;
                return '{"should":"not-be-used"}';
              }),
          }).pipe(Effect.provideService(Scope.Scope, fileOnlyScope));
          expect(fileOnlyKeyringCalled).toBe(false);
          expect(yield* fileSystem.exists(path.join(isolatedFileOnly, "auth.json"))).toBe(false);
          yield* Scope.close(fileOnlyScope, Exit.void);
        }),
    );

    it.effect(
      "persists rotated OAuth refresh tokens back to keyring with compare-and-swap on cleanup",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const runtimeTempRoot = yield* makeTempDir("t3code-codex-cas-tmp-");
          const sourceHome = yield* makeTempDir("t3code-codex-cas-src-");
          const canonicalSourceHome = yield* fileSystem.realPath(sourceHome);
          const expectedAccount = codexAuthKeyringKey(canonicalSourceHome);

          const initialPayload = JSON.stringify({
            tokens: { refresh_token: "rt-1", access_token: "at-1" },
            last_refresh: "2026-12-09T01:00:00Z",
          });
          const rotatedPayload = JSON.stringify({
            tokens: { refresh_token: "rt-2", access_token: "at-2" },
            last_refresh: "2026-12-09T02:00:00Z",
          });
          const concurrentNewerPayload = JSON.stringify({
            tokens: { refresh_token: "rt-3", access_token: "at-3" },
            last_refresh: "2026-12-09T03:00:00Z",
          });

          // 1. When Codex rotates temp auth.json, cleanup writes the rotated payload back to keyring.
          let storedKeyring: string | undefined = initialPayload;
          const writes: Array<{
            readonly service: string;
            readonly account: string;
            readonly secret: string;
          }> = [];
          const rotatedScope = yield* Scope.make();
          const isolatedRotated = yield* prepareUnattendedCodexHome({
            sourceHomePath: sourceHome,
            runtimeTempRoot,
            readKeyringSecret: () => Effect.sync(() => storedKeyring),
            writeKeyringSecret: (entry) =>
              Effect.sync(() => {
                writes.push(entry);
                storedKeyring = entry.secret;
              }),
          }).pipe(Effect.provideService(Scope.Scope, rotatedScope));

          yield* fileSystem.writeFileString(
            path.join(isolatedRotated, "auth.json"),
            rotatedPayload,
          );
          yield* Scope.close(rotatedScope, Exit.void);
          expect(yield* fileSystem.exists(isolatedRotated)).toBe(false);
          expect(writes).toEqual([
            { service: "Codex Auth", account: expectedAccount, secret: rotatedPayload },
          ]);
          expect(storedKeyring).toBe(rotatedPayload);

          // 2. When temp auth.json is unchanged, cleanup performs no keyring write.
          const unchangedWrites: Array<string> = [];
          const unchangedScope = yield* Scope.make();
          const isolatedUnchanged = yield* prepareUnattendedCodexHome({
            sourceHomePath: sourceHome,
            runtimeTempRoot,
            readKeyringSecret: () => Effect.sync(() => storedKeyring),
            writeKeyringSecret: (entry) =>
              Effect.sync(() => {
                unchangedWrites.push(entry.secret);
              }),
          }).pipe(Effect.provideService(Scope.Scope, unchangedScope));
          yield* Scope.close(unchangedScope, Exit.void);
          expect(yield* fileSystem.exists(isolatedUnchanged)).toBe(false);
          expect(unchangedWrites).toEqual([]);

          // 3. When another session already rotated the keyring to a newer token, CAS does NOT clobber it.
          storedKeyring = initialPayload;
          const clobberWrites: Array<string> = [];
          const casScope = yield* Scope.make();
          const isolatedCas = yield* prepareUnattendedCodexHome({
            sourceHomePath: sourceHome,
            runtimeTempRoot,
            readKeyringSecret: () => Effect.sync(() => storedKeyring),
            writeKeyringSecret: (entry) =>
              Effect.sync(() => {
                clobberWrites.push(entry.secret);
                storedKeyring = entry.secret;
              }),
          }).pipe(Effect.provideService(Scope.Scope, casScope));
          // Simulate concurrent interactive session updating keyring to a newer token before close.
          storedKeyring = concurrentNewerPayload;
          yield* fileSystem.writeFileString(path.join(isolatedCas, "auth.json"), rotatedPayload);
          yield* Scope.close(casScope, Exit.void);
          expect(yield* fileSystem.exists(isolatedCas)).toBe(false);
          expect(clobberWrites).toEqual([]);
          expect(storedKeyring).toBe(concurrentNewerPayload);

          // 4. An empty/credential-less JSON object (`{}`) never overwrites valid keyring credentials.
          storedKeyring = initialPayload;
          const emptyWrites: Array<string> = [];
          const emptyScope = yield* Scope.make();
          const isolatedEmpty = yield* prepareUnattendedCodexHome({
            sourceHomePath: sourceHome,
            runtimeTempRoot,
            readKeyringSecret: () => Effect.sync(() => storedKeyring),
            writeKeyringSecret: (entry) =>
              Effect.sync(() => {
                emptyWrites.push(entry.secret);
                storedKeyring = entry.secret;
              }),
          }).pipe(Effect.provideService(Scope.Scope, emptyScope));
          yield* fileSystem.writeFileString(path.join(isolatedEmpty, "auth.json"), "{}");
          yield* Scope.close(emptyScope, Exit.void);
          expect(yield* fileSystem.exists(isolatedEmpty)).toBe(false);
          expect(emptyWrites).toEqual([]);
          expect(storedKeyring).toBe(initialPayload);
        }),
    );

    it.effect("retires leftover unattended Codex temp directories at startup", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parent = yield* makeTempDir("t3code-codex-retire-");
        const tempRoot = path.join(parent, "codex");
        const staleFile = path.join(tempRoot, "run-stale", "unattended-codex-home", "config.toml");
        yield* writeTextFile(staleFile, "# stale\n");

        const removeRetired = yield* retireCodexUnattendedTempDirs(tempRoot);
        expect(yield* fileSystem.exists(tempRoot)).toBe(false);
        yield* removeRetired;
        expect(yield* fileSystem.readDirectory(parent)).toEqual([]);
      }),
    );
  });
});
