import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ManagedPolicyDocument } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ServerSettingsModule from "../../serverSettings.ts";
import {
  makeVisibilityAuthorityTracker,
  readVisibilityAuthority,
  readVisibilityFields,
  type VisibilityAuthority,
} from "./visibilityAuthority.ts";

const makeLayer = (
  options: {
    readonly policy?: ManagedPolicyDocument;
    readonly wrapFs?: (fs: FileSystem.FileSystem) => FileSystem.FileSystem;
  } = {},
) => {
  const fsLayer =
    options.wrapFs === undefined
      ? Layer.empty
      : Layer.effect(FileSystem.FileSystem, Effect.map(FileSystem.FileSystem, options.wrapFs));
  const baseDeps = Layer.mergeAll(
    Layer.fresh(SqlitePersistence.layerMemory),
    Layer.fresh(
      ServerConfig.layerTest(process.cwd(), {
        prefix: "t3code-rd7-ru3-settings-",
      }),
    ),
  );
  const serviceLayer = ServerSettingsModule.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ManagedPolicy.layerTest(options.policy)),
    Layer.provideMerge(baseDeps),
  );
  return options.wrapFs === undefined
    ? serviceLayer
    : serviceLayer.pipe(Layer.provideMerge(fsLayer));
};

const pollUntilAuthority = Effect.fn("pollUntilAuthority")(function* (
  service: ServerSettingsModule.ServerSettingsService["Service"],
  predicate: (authority: VisibilityAuthority) => boolean,
  options?: { readonly adjustStep?: Duration.Input },
) {
  const current = yield* readVisibilityAuthority(service);
  if (predicate(current)) return current;
  const changes = service.visibilityAuthorityChanges;
  if (changes === undefined) {
    return yield* Effect.die(new Error("Missing visibilityAuthorityChanges stream"));
  }
  const matched = yield* Deferred.make<VisibilityAuthority>();
  const watcher = yield* changes.pipe(
    Stream.filter(predicate),
    Stream.runHead,
    Effect.tap((opt) => (opt._tag === "Some" ? Deferred.succeed(matched, opt.value) : Effect.void)),
    Effect.forkScoped,
  );
  yield* Effect.yieldNow;
  const afterSubscribe = yield* readVisibilityAuthority(service);
  if (predicate(afterSubscribe)) {
    yield* Fiber.interrupt(watcher);
    return afterSubscribe;
  }
  if (options?.adjustStep !== undefined) {
    const step = options.adjustStep;
    const adjuster = yield* Effect.forever(
      TestClock.adjust(step).pipe(Effect.andThen(Effect.yieldNow)),
    ).pipe(Effect.forkScoped);
    const result = yield* Deferred.await(matched);
    yield* Fiber.interrupt(adjuster);
    yield* Fiber.interrupt(watcher);
    return result;
  }
  const result = yield* Deferred.await(matched);
  yield* Fiber.interrupt(watcher);
  return result;
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "RD-7 R-U3 (§6.1) visibility authority & watcher health",
  (it) => {
    it.effect(
      "R-U3 #1: absent file, valid sparse file, and explicit off verify after registration and post-registration read",
      () =>
        Effect.gen(function* () {
          // 1a. Absent file
          yield* Effect.gen(function* () {
            const service = yield* ServerSettingsModule.ServerSettingsService;
            const beforeStart = yield* readVisibilityAuthority(service);
            assert.equal(beforeStart.state, "unavailable");
            if (beforeStart.state === "unavailable") {
              assert.equal(beforeStart.reason, "not-started");
            }
            yield* service.start;
            const verified = yield* readVisibilityAuthority(service);
            assert.equal(verified.state, "verified");
            if (verified.state === "verified") {
              assert.equal(verified.source, "absent");
              assert.equal(verified.filter.hideTaggedThreads, false);
              assert.deepEqual(verified.filter.hiddenThreadTags, []);
              assert.isAbove(verified.generation, 0);
            }
          }).pipe(Effect.provide(makeLayer()));

          // 1b. Valid sparse file {}
          yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const { settingsPath } = yield* ServerConfig.ServerConfig;
            const service = yield* ServerSettingsModule.ServerSettingsService;
            yield* fs.makeDirectory(path.dirname(settingsPath), { recursive: true });
            yield* fs.writeFileString(settingsPath, "{}\n");
            yield* service.start;
            const verified = yield* pollUntilAuthority(service, (a) => a.state === "verified", {
              adjustStep: "150 millis",
            });
            assert.equal(verified.state, "verified");
            if (verified.state === "verified") {
              assert.equal(verified.source, "file");
              assert.equal(verified.filter.hideTaggedThreads, false);
              assert.deepEqual(verified.filter.hiddenThreadTags, []);
            }
          }).pipe(Effect.provide(makeLayer()));

          // 1c. Explicit off
          yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const { settingsPath } = yield* ServerConfig.ServerConfig;
            const service = yield* ServerSettingsModule.ServerSettingsService;
            yield* fs.makeDirectory(path.dirname(settingsPath), { recursive: true });
            yield* fs.writeFileString(
              settingsPath,
              JSON.stringify({ hideTaggedThreads: false, hiddenThreadTags: ["private"] }),
            );
            yield* service.start;
            const verified = yield* pollUntilAuthority(service, (a) => a.state === "verified", {
              adjustStep: "150 millis",
            });
            assert.equal(verified.state, "verified");
            if (verified.state === "verified") {
              assert.equal(verified.source, "file");
              assert.equal(verified.filter.hideTaggedThreads, false);
              assert.deepEqual(verified.filter.hiddenThreadTags, ["private"]);
            }
          }).pipe(Effect.provide(makeLayer()));
        }),
    );

    it.effect(
      "R-U3 #2: malformed JSON, wrong-typed flag, mixed array, and blank tag fail closed while native getSettings is unchanged",
      () =>
        Effect.gen(function* () {
          assert.deepEqual(readVisibilityFields(null), {
            ok: false,
            reason: "invalid-visibility-fields",
          });
          assert.deepEqual(readVisibilityFields([]), {
            ok: false,
            reason: "invalid-visibility-fields",
          });

          const cases: ReadonlyArray<{
            readonly name: string;
            readonly raw: string;
            readonly expectedReason: "parse-failed" | "invalid-visibility-fields";
            readonly expectedNativeTags: ReadonlyArray<string>;
          }> = [
            {
              name: "malformed JSON",
              raw: "{ broken json",
              expectedReason: "parse-failed",
              expectedNativeTags: [],
            },
            {
              name: "wrong-typed flag",
              raw: JSON.stringify({ hideTaggedThreads: "yes", hiddenThreadTags: ["secret"] }),
              expectedReason: "invalid-visibility-fields",
              expectedNativeTags: [],
            },
            {
              name: "mixed array",
              raw: JSON.stringify({ hideTaggedThreads: true, hiddenThreadTags: ["secret", 42] }),
              expectedReason: "invalid-visibility-fields",
              expectedNativeTags: ["secret"],
            },
            {
              name: "blank tag",
              raw: JSON.stringify({ hideTaggedThreads: true, hiddenThreadTags: ["   "] }),
              expectedReason: "invalid-visibility-fields",
              expectedNativeTags: ["   "],
            },
          ];

          for (const testCase of cases) {
            yield* Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const path = yield* Path.Path;
              const { settingsPath } = yield* ServerConfig.ServerConfig;
              const service = yield* ServerSettingsModule.ServerSettingsService;
              yield* fs.makeDirectory(path.dirname(settingsPath), { recursive: true });
              yield* fs.writeFileString(settingsPath, testCase.raw);
              yield* service.start;
              const authority = yield* readVisibilityAuthority(service);
              assert.equal(authority.state, "unavailable", testCase.name);
              if (authority.state === "unavailable") {
                assert.equal(authority.reason, testCase.expectedReason, testCase.name);
              }
              const native = yield* service.getSettings;
              assert.deepEqual(native.hiddenThreadTags, testCase.expectedNativeTags, testCase.name);
            }).pipe(Effect.provide(makeLayer()));
          }
        }),
    );

    it.effect(
      "R-U3 #3: malformed file stays unavailable even when one or both visibility fields are locked by managed policy",
      () =>
        Effect.gen(function* () {
          const oneLockedPolicy: ManagedPolicyDocument = {
            schemaVersion: 1,
            organization: "Atum Test Org",
            settings: {
              hideTaggedThreads: { value: true, locked: true },
            },
          };
          const bothLockedPolicy: ManagedPolicyDocument = {
            schemaVersion: 1,
            organization: "Atum Test Org",
            settings: {
              hideTaggedThreads: { value: true, locked: true },
              hiddenThreadTags: { value: ["secret"], locked: true },
            },
          };

          for (const policy of [oneLockedPolicy, bothLockedPolicy]) {
            for (const raw of [
              "{ malformed",
              JSON.stringify({ hideTaggedThreads: "not-a-bool", hiddenThreadTags: ["secret"] }),
              JSON.stringify({ hideTaggedThreads: true, hiddenThreadTags: ["secret", "  "] }),
            ]) {
              yield* Effect.gen(function* () {
                const fs = yield* FileSystem.FileSystem;
                const path = yield* Path.Path;
                const { settingsPath } = yield* ServerConfig.ServerConfig;
                const service = yield* ServerSettingsModule.ServerSettingsService;
                yield* fs.makeDirectory(path.dirname(settingsPath), { recursive: true });
                yield* fs.writeFileString(settingsPath, raw);
                yield* service.start;
                const authority = yield* readVisibilityAuthority(service);
                assert.equal(authority.state, "unavailable");
              }).pipe(Effect.provide(makeLayer({ policy })));
            }
          }
        }),
    );

    it.effect(
      "R-U3 #4: observed change sets read-pending before debounce elapses and verifies only after reload",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { settingsPath } = yield* ServerConfig.ServerConfig;
          const service = yield* ServerSettingsModule.ServerSettingsService;
          yield* fs.makeDirectory(path.dirname(settingsPath), { recursive: true });
          yield* fs.writeFileString(settingsPath, JSON.stringify({ hideTaggedThreads: false }));
          yield* service.start;
          const initial = yield* readVisibilityAuthority(service);
          assert.equal(initial.state, "verified");

          yield* writeFileStringAtomically({
            filePath: settingsPath,
            contents: JSON.stringify({
              hideTaggedThreads: true,
              hiddenThreadTags: ["work-secret"],
            }),
          });

          // Before debounce elapses (TestClock NOT advanced), authority MUST become read-pending!
          const pending = yield* pollUntilAuthority(
            service,
            (a) => a.state === "unavailable" && a.reason === "read-pending",
          );
          assert.equal(pending.state, "unavailable");
          if (pending.state === "unavailable") {
            assert.equal(pending.reason, "read-pending");
          }

          // Advance TestClock past the 100ms debounce -> reload runs -> verified!
          const verifiedAfter = yield* pollUntilAuthority(
            service,
            (a) => a.state === "verified" && a.filter.hideTaggedThreads === true,
            { adjustStep: "150 millis" },
          );
          assert.equal(verifiedAfter.state, "verified");
          if (verifiedAfter.state === "verified") {
            assert.deepEqual(verifiedAfter.filter.hiddenThreadTags, ["work-secret"]);
          }
        }).pipe(Effect.provide(makeLayer())),
    );

    it.effect(
      "R-U3 #5 & #6: injected watch registration failure stays watch-lost across reads and native saves, then recovers with new incarnation and generation",
      () =>
        Effect.gen(function* () {
          let watchAttempts = 0;
          let failWatches = true;

          yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const { settingsPath } = yield* ServerConfig.ServerConfig;
            const service = yield* ServerSettingsModule.ServerSettingsService;
            yield* fs.makeDirectory(path.dirname(settingsPath), { recursive: true });
            yield* fs.writeFileString(settingsPath, JSON.stringify({ hideTaggedThreads: false }));

            yield* service.start;

            // Case 5: startup succeeded on disk read, but watch registration failed -> watch-lost
            const afterStart = yield* readVisibilityAuthority(service);
            assert.equal(afterStart.state, "unavailable");
            if (afterStart.state === "unavailable") {
              assert.equal(afterStart.reason, "watch-lost");
            }
            const settings = yield* service.getSettings;
            assert.equal(settings.hideTaggedThreads, false);

            // Native save succeeds, updates settings, but CANNOT clear lost watch
            const saved = yield* service.updateSettings({
              hideTaggedThreads: true,
              hiddenThreadTags: ["private"],
            });
            assert.equal(saved.hideTaggedThreads, true);
            const afterSave = yield* readVisibilityAuthority(service);
            assert.equal(afterSave.state, "unavailable");
            if (afterSave.state === "unavailable") {
              assert.equal(afterSave.reason, "watch-lost");
            }
            const lostGeneration = afterSave.generation;

            // Case 6: Lift injected failure; advance TestClock past 1s backoff -> recovery registers watch & reloads
            failWatches = false;
            const recovered = yield* pollUntilAuthority(
              service,
              (a) => a.state === "verified" && a.filter.hideTaggedThreads === true,
              { adjustStep: "1 second" },
            );
            assert.equal(recovered.state, "verified");
            assert.isAbove(recovered.generation, lostGeneration);
            assert.isAtLeast(watchAttempts, 2);
          }).pipe(
            Effect.provide(
              makeLayer({
                wrapFs: (fs) => ({
                  ...fs,
                  watch: (targetPath, options) => {
                    watchAttempts += 1;
                    if (failWatches) {
                      return Stream.fail(
                        PlatformError.systemError({
                          _tag: "Unknown",
                          module: "FileSystem",
                          method: "watch",
                          pathOrDescriptor: targetPath,
                          cause: new Error("injected watch registration failure"),
                        }),
                      );
                    }
                    return fs.watch(targetPath, options);
                  },
                }),
              }),
            ),
          );
        }),
    );

    it.effect(
      "R-U3 #7: symlink target watch failure produces watch-lost, then target replacement transitions through target-retargeting before verified",
      () =>
        Effect.gen(function* () {
          let failTargetA = true;
          let targetADir = "";

          yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const { settingsPath } = yield* ServerConfig.ServerConfig;
            const service = yield* ServerSettingsModule.ServerSettingsService;
            const baseDir = path.dirname(settingsPath);
            const dirA = path.join(baseDir, "target-a");
            const dirB = path.join(baseDir, "target-b");
            targetADir = path.resolve(dirA);
            const fileA = path.join(dirA, "settings-a.json");
            const fileB = path.join(dirB, "settings-b.json");
            yield* fs.makeDirectory(dirA, { recursive: true });
            yield* fs.makeDirectory(dirB, { recursive: true });
            yield* fs.writeFileString(fileA, JSON.stringify({ hideTaggedThreads: false }));
            yield* fs.writeFileString(
              fileB,
              JSON.stringify({ hideTaggedThreads: true, hiddenThreadTags: ["retargeted"] }),
            );
            yield* fs.symlink(fileA, settingsPath);

            yield* service.start;
            const whileTargetALost = yield* readVisibilityAuthority(service);
            assert.equal(whileTargetALost.state, "unavailable");
            if (whileTargetALost.state === "unavailable") {
              assert.equal(whileTargetALost.reason, "watch-lost");
            }

            const transitions: Array<VisibilityAuthority> = [];
            yield* service.visibilityAuthorityChanges!.pipe(
              Stream.runForEach((authority) =>
                Effect.sync(() => {
                  transitions.push(authority);
                }),
              ),
              Effect.forkScoped,
            );
            yield* Effect.yieldNow;

            // Atomically repoint symlink from fileA -> fileB
            const tmpLink = path.join(baseDir, "settings.repoint.tmp");
            yield* fs.symlink(fileB, tmpLink);
            yield* fs.rename(tmpLink, settingsPath);

            const verified = yield* pollUntilAuthority(
              service,
              (a) =>
                a.state === "verified" &&
                a.filter.hideTaggedThreads === true &&
                a.filter.hiddenThreadTags.includes("retargeted"),
              { adjustStep: "150 millis" },
            );
            assert.equal(verified.state, "verified");
            const sawRetargeting = transitions.some(
              (t) => t.state === "unavailable" && t.reason === "target-retargeting",
            );
            assert.isTrue(sawRetargeting, "expected target-retargeting during symlink switch");
            failTargetA = false;
          }).pipe(
            Effect.provide(
              makeLayer({
                wrapFs: (fs) => ({
                  ...fs,
                  watch: (targetPath, options) => {
                    if (failTargetA && targetADir.length > 0 && targetPath.includes("target-a")) {
                      return Stream.fail(
                        PlatformError.systemError({
                          _tag: "Unknown",
                          module: "FileSystem",
                          method: "watch",
                          pathOrDescriptor: targetPath,
                          cause: new Error("injected symlink target watch failure"),
                        }),
                      );
                    }
                    return fs.watch(targetPath, options);
                  },
                }),
              }),
            ),
          );
        }),
    );

    it.effect(
      "R-U3 #8 & #28a: slow earlier reload completing after a later observation or reload is ignored",
      () =>
        Effect.gen(function* () {
          const read1Started = yield* Deferred.make<void>();
          const releaseRead1 = yield* Deferred.make<void>();
          let readCount = 0;

          yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const { settingsPath } = yield* ServerConfig.ServerConfig;
            const service = yield* ServerSettingsModule.ServerSettingsService;
            yield* fs.makeDirectory(path.dirname(settingsPath), { recursive: true });
            yield* fs.writeFileString(
              settingsPath,
              JSON.stringify({ hideTaggedThreads: true, hiddenThreadTags: ["stale-tag"] }),
            );

            // Start in background; initial reload (read #1) pauses on releaseRead1
            const startFiber = yield* service.start.pipe(Effect.forkScoped);
            yield* Deferred.await(read1Started);
            const genBeforeWrite = (yield* readVisibilityAuthority(service)).generation;

            // While read #1 is still in flight, write a second change on disk -> observeChange
            // raises generation, invalidates read #1's loadToken, and sets read-pending.
            yield* writeFileStringAtomically({
              filePath: settingsPath,
              contents: JSON.stringify({
                hideTaggedThreads: true,
                hiddenThreadTags: ["fresh-tag"],
              }),
            });

            const pendingState = yield* pollUntilAuthority(
              service,
              (a) =>
                a.state === "unavailable" &&
                a.reason === "read-pending" &&
                a.generation > genBeforeWrite,
            );
            assert.equal(pendingState.state, "unavailable");

            // Release slow read #1: its obsolete token MUST be ignored so state stays read-pending!
            yield* Deferred.succeed(releaseRead1, undefined);
            yield* Fiber.await(startFiber);

            const stillPending = yield* readVisibilityAuthority(service);
            assert.equal(stillPending.state, "unavailable");
            if (stillPending.state === "unavailable") {
              assert.equal(stillPending.reason, "read-pending");
            }

            // Now advance debounce so reload #2 runs and verifies "fresh-tag"
            const finalVerified = yield* pollUntilAuthority(
              service,
              (a) => a.state === "verified" && a.filter.hiddenThreadTags.includes("fresh-tag"),
              { adjustStep: "150 millis" },
            );
            assert.equal(finalVerified.state, "verified");
            if (finalVerified.state === "verified") {
              assert.deepEqual(finalVerified.filter.hiddenThreadTags, ["fresh-tag"]);
            }
          }).pipe(
            Effect.provide(
              makeLayer({
                wrapFs: (fs) => ({
                  ...fs,
                  readFileString: (filePath, encoding) => {
                    if (filePath.endsWith("settings.json")) {
                      readCount += 1;
                      if (readCount === 1) {
                        return fs.readFileString(filePath, encoding).pipe(
                          Effect.tap(() => Deferred.succeed(read1Started, undefined)),
                          Effect.tap(() => Deferred.await(releaseRead1)),
                        );
                      }
                    }
                    return fs.readFileString(filePath, encoding);
                  },
                }),
              }),
            ),
          );

          // Explicit R-U3 #8 tracker check: slow reload #1 completing AFTER reload #2 finished is ignored
          const tracker = yield* makeVisibilityAuthorityTracker();
          tracker.markStarted();
          tracker.onPrimaryRegistered();
          const slowToken = tracker.beginLoad();
          const fastToken = tracker.beginLoad();
          const appliedFast = tracker.completeLoad(fastToken, {
            state: "valid",
            filter: { hideTaggedThreads: true, hiddenThreadTags: ["newer"] },
            source: "file",
          });
          assert.isTrue(appliedFast.applied);
          const appliedSlow = tracker.completeLoad(slowToken, {
            state: "valid",
            filter: { hideTaggedThreads: false, hiddenThreadTags: ["older"] },
            source: "file",
          });
          assert.isFalse(appliedSlow.applied);
          const current = tracker.current();
          assert.equal(current.state, "verified");
          if (current.state === "verified") {
            assert.equal(current.filter.hideTaggedThreads, true);
            assert.deepEqual(current.filter.hiddenThreadTags, ["newer"]);
          }
        }),
    );

    it.effect(
      "R-U3 #9: file replaced by a directory produces read-failed, then repairing restores verified",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { settingsPath } = yield* ServerConfig.ServerConfig;
          const service = yield* ServerSettingsModule.ServerSettingsService;
          yield* fs.makeDirectory(path.dirname(settingsPath), { recursive: true });
          yield* fs.writeFileString(settingsPath, JSON.stringify({ hideTaggedThreads: false }));
          yield* service.start;
          assert.equal((yield* readVisibilityAuthority(service)).state, "verified");

          // Replace settings.json with a directory
          yield* fs.remove(settingsPath);
          yield* fs.makeDirectory(settingsPath);

          const failed = yield* pollUntilAuthority(
            service,
            (a) => a.state === "unavailable" && a.reason === "read-failed",
            { adjustStep: "150 millis" },
          );
          assert.equal(failed.state, "unavailable");
          if (failed.state === "unavailable") {
            assert.equal(failed.reason, "read-failed");
          }

          // Repair by removing directory and writing a valid file
          yield* fs.remove(settingsPath, { recursive: true });
          yield* writeFileStringAtomically({
            filePath: settingsPath,
            contents: JSON.stringify({ hideTaggedThreads: true, hiddenThreadTags: ["repaired"] }),
          });

          const repaired = yield* pollUntilAuthority(
            service,
            (a) => a.state === "verified" && a.filter.hiddenThreadTags.includes("repaired"),
            { adjustStep: "150 millis" },
          );
          assert.equal(repaired.state, "verified");
        }).pipe(Effect.provide(makeLayer())),
    );

    it.effect(
      "R-U3 #10: managed lock overrides conflicting valid file and managed defaults apply to absent file",
      () =>
        Effect.gen(function* () {
          // 10a. Managed lock over conflicting valid file
          const lockPolicy: ManagedPolicyDocument = {
            schemaVersion: 1,
            organization: "Atum Corp",
            settings: {
              hideTaggedThreads: { value: true, locked: true },
              hiddenThreadTags: { value: ["confidential"], locked: true },
            },
          };
          yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const { settingsPath } = yield* ServerConfig.ServerConfig;
            const service = yield* ServerSettingsModule.ServerSettingsService;
            yield* fs.makeDirectory(path.dirname(settingsPath), { recursive: true });
            yield* fs.writeFileString(
              settingsPath,
              JSON.stringify({ hideTaggedThreads: false, hiddenThreadTags: ["other"] }),
            );
            yield* service.start;
            const verified = yield* pollUntilAuthority(service, (a) => a.state === "verified", {
              adjustStep: "150 millis",
            });
            assert.equal(verified.state, "verified");
            if (verified.state === "verified") {
              assert.equal(verified.source, "file");
              assert.equal(verified.filter.hideTaggedThreads, true);
              assert.deepEqual(verified.filter.hiddenThreadTags, ["confidential"]);
              assert.deepEqual([...verified.lockedPaths].toSorted(), [
                "hiddenThreadTags",
                "hideTaggedThreads",
              ]);
            }
          }).pipe(Effect.provide(makeLayer({ policy: lockPolicy })));

          // 10b. Managed defaults with absent file
          const defaultPolicy: ManagedPolicyDocument = {
            schemaVersion: 1,
            organization: "Atum Corp",
            settings: {
              hideTaggedThreads: { value: true, locked: false },
              hiddenThreadTags: { value: ["policy-default"], locked: false },
            },
          };
          yield* Effect.gen(function* () {
            const service = yield* ServerSettingsModule.ServerSettingsService;
            yield* service.start;
            const verified = yield* readVisibilityAuthority(service);
            assert.equal(verified.state, "verified");
            if (verified.state === "verified") {
              assert.equal(verified.source, "absent");
              assert.equal(verified.filter.hideTaggedThreads, true);
              assert.deepEqual(verified.filter.hiddenThreadTags, ["policy-default"]);
            }
          }).pipe(Effect.provide(makeLayer({ policy: defaultPolicy })));
        }),
    );

    it.effect(
      "R-U3 #28b: failed symlink resolution (symlink cycle or readLink failure) reads watch-lost, not regular file",
      () =>
        Effect.gen(function* () {
          // Part 1: Symlink cycle at startup -> target becomes watch-lost (watch reason takes priority over read-failed)
          yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const { settingsPath } = yield* ServerConfig.ServerConfig;
            const service = yield* ServerSettingsModule.ServerSettingsService;
            const dir = path.dirname(settingsPath);
            yield* fs.makeDirectory(dir, { recursive: true });
            const linkA = path.join(dir, "loop-a.json");
            const linkB = path.join(dir, "loop-b.json");
            yield* fs.symlink(linkB, linkA);
            yield* fs.symlink(linkA, linkB);
            yield* fs.symlink(linkA, settingsPath);

            yield* Effect.exit(service.start);
            const authority = yield* readVisibilityAuthority(service);
            assert.equal(authority.state, "unavailable");
            if (authority.state === "unavailable") {
              assert.equal(authority.reason, "watch-lost");
            }
          }).pipe(Effect.provide(makeLayer()));

          // Part 2: Regular file readable on disk, but readLink fails (unreadable link) -> watch-lost, never "no target"
          yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const { settingsPath } = yield* ServerConfig.ServerConfig;
            const service = yield* ServerSettingsModule.ServerSettingsService;
            yield* fs.makeDirectory(path.dirname(settingsPath), { recursive: true });
            yield* fs.writeFileString(settingsPath, JSON.stringify({ hideTaggedThreads: false }));

            yield* service.start;
            const authority = yield* readVisibilityAuthority(service);
            assert.equal(authority.state, "unavailable");
            if (authority.state === "unavailable") {
              assert.equal(authority.reason, "watch-lost");
            }
          }).pipe(
            Effect.provide(
              makeLayer({
                wrapFs: (fs) => ({
                  ...fs,
                  readLink: (targetPath) =>
                    targetPath.endsWith("settings.json")
                      ? Effect.fail(
                          PlatformError.systemError({
                            _tag: "PermissionDenied",
                            module: "FileSystem",
                            method: "readLink",
                            pathOrDescriptor: targetPath,
                            cause: new Error("EACCES: permission denied"),
                          }),
                        )
                      : fs.readLink(targetPath),
                }),
              }),
            ),
          );
        }),
    );
  },
);
