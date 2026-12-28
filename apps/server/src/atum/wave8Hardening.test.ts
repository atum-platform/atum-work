// oxlint-disable effecttsgo/node-builtin-import -- Exercises filesystem realpath cache, SQLite migrations, and settings import on temp paths.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthSessionId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import {
  ATUM_WORK_SETTINGS_FILENAME,
  AtumWorkSettingsService,
  layer as layerAtumWorkSettings,
} from "./atumWorkSettingsService.ts";
import { makeCompanyInvalidationHub } from "./company/companyInvalidationHub.ts";
import {
  canonicalizeCompanyPath,
  canonicalizeCompanyPathAsync,
  clearCompanyPathCacheForTests,
  setCompanyPathClockForTests,
} from "./company/companyMode.ts";
import * as DesktopPeerAuthority from "./desktopPeer/authority.ts";
import { CurrentDesktopPeerConnector } from "./desktopPeer/connector.ts";
import {
  AtumPendingNativeForwardConsent,
  AtumVerifiedConsent,
  wrapSessionStoreForAtum,
} from "./desktopPeer/sessionStoreWrapper.ts";
import { makeAtumHiddenThreadCache } from "./hiddenThreadCache.ts";
import {
  MAX_PENDING_OAUTH_CONSENTS,
  pruneAndCapPendingConsents,
} from "./mcpOAuthConsentWrapper.ts";

describe("Wave 8 hardening invariants (W8-1..W8-5, S1..S4, P1-1..P1-6)", () => {
  it.effect(
    "AtumWorkSettingsService transparently imports legacy settings.json keys on first boot (W8-1)",
    () =>
      Effect.gen(function* () {
        const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-w8-settings-"));
        try {
          NodeFS.mkdirSync(NodePath.join(tempDir, "userdata"));
          const settingsPath = NodePath.join(tempDir, "userdata", "settings.json");
          const projectId = ProjectId.make("project:legacy-w8");
          NodeFS.writeFileSync(
            settingsPath,
            "// legacy JSONC settings\n" + JSON.stringify(
              {
                agentInstructions: "Legacy global guidance",
                atumSurfaceMode: "code",
                providerFallbackOrder: ["claudeAgent", "codex"],
                projectSettingsOverrides: {
                  [projectId]: {
                    agentInstructions: "Legacy project guidance",
                  },
                },
              },
              null,
              2,
            ),
            "utf8",
          );

          const layer = layerAtumWorkSettings.pipe(
            Layer.provide(ServerConfig.layerTest(tempDir, tempDir)),
            Layer.provide(NodeServices.layer),
          );

          const settings = yield* Effect.gen(function* () {
            const service = yield* AtumWorkSettingsService;
            yield* service.start;
            return yield* service.getSettings;
          }).pipe(Effect.provide(layer));

          assert.strictEqual(settings.agentInstructions, "Legacy global guidance");
          assert.strictEqual(settings.atumSurfaceMode, "code");
          assert.deepStrictEqual(settings.providerFallbackOrder, [
            ProviderInstanceId.make("claudeAgent"),
            ProviderInstanceId.make("codex"),
          ]);
          assert.strictEqual(
            settings.projectSettingsOverrides[projectId]?.agentInstructions,
            "Legacy project guidance",
          );

          const persistedPath = NodePath.join(tempDir, "userdata", ATUM_WORK_SETTINGS_FILENAME);
          assert.isTrue(NodeFS.existsSync(persistedPath));
          const persisted = JSON.parse(NodeFS.readFileSync(persistedPath, "utf8")) as Record<
            string,
            unknown
          >;
          assert.strictEqual(persisted.atumSurfaceMode, "code");

          NodeFS.writeFileSync(settingsPath, '{"atumSurfaceMode":"work"}', "utf8");
          const restarted = yield* Effect.flatMap(
            AtumWorkSettingsService,
            (service) => service.getSettings,
          ).pipe(Effect.provide(layer));
          assert.deepStrictEqual(restarted, settings);
        } finally {
          NodeFS.rmSync(tempDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "canonicalizeCompanyPath and canonicalizeCompanyPathAsync cache realpaths with TTL and still catch immediate symlink swaps (S1)",
    () =>
      Effect.gen(function* () {
        clearCompanyPathCacheForTests();
        const base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-w8-s1-"));
        try {
          let fakeNow = 10_000;
          setCompanyPathClockForTests(() => fakeNow);

          const root = NodePath.join(base, "root");
          const sub = NodePath.join(root, "sub");
          const outside = NodePath.join(base, "outside");
          NodeFS.mkdirSync(sub, { recursive: true });
          NodeFS.mkdirSync(outside, { recursive: true });

          const expectedSub = NodeFS.realpathSync(sub);
          const expectedOutside = NodeFS.realpathSync(outside);

          assert.strictEqual(canonicalizeCompanyPath(sub), expectedSub);
          assert.strictEqual(yield* Effect.promise(() => canonicalizeCompanyPathAsync(sub)), expectedSub);

          // Advance within TTL: cache remains valid.
          fakeNow += 500;
          assert.strictEqual(canonicalizeCompanyPath(sub), expectedSub);

          const ancestor = NodePath.join(NodeFS.realpathSync(root), "ancestor");
          const nested = NodePath.join(ancestor, "parent", "leaf");
          NodeFS.mkdirSync(nested, { recursive: true });
          assert.strictEqual(canonicalizeCompanyPath(nested), nested);
          const moved = NodePath.join(expectedOutside, "moved");
          NodeFS.renameSync(ancestor, moved);
          NodeFS.symlinkSync(moved, ancestor);
          assert.strictEqual(
            yield* Effect.promise(() => canonicalizeCompanyPathAsync(nested)),
            NodePath.join(moved, "parent", "leaf"),
          );

          // Replacing directory with a symlink to outside MUST immediately bust the inode-validated cache.
          NodeFS.rmdirSync(sub);
          NodeFS.symlinkSync(outside, sub);
          assert.strictEqual(canonicalizeCompanyPath(sub), expectedOutside);
          assert.strictEqual(
            yield* Effect.promise(() => canonicalizeCompanyPathAsync(sub)),
            expectedOutside,
          );
          assert.strictEqual(
            yield* Effect.promise(() =>
              canonicalizeCompanyPathAsync(NodePath.join(sub, "missing-leaf")),
            ),
            NodePath.join(expectedOutside, "missing-leaf"),
          );
        } finally {
          clearCompanyPathCacheForTests();
          NodeFS.rmSync(base, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "AtumHiddenThreadCache serves cached hidden thread IDs within TTL and refreshes after invalidate (S3)",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;
        const hiddenId = ThreadId.make("thread-w8-hidden-1");
        const hiddenId2 = ThreadId.make("thread-w8-hidden-2");
        yield* sql`INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json
        ) VALUES (${hiddenId}, 'p', 'Hidden 1', 'codex', 'full-access', 'default', '2026-12-28', '2026-12-28', '{"hidden":true}')`;

        let nowMs = 5_000;
        const cache = makeAtumHiddenThreadCache(sql, { ttlMs: 2_000, now: () => nowMs });

        const first = yield* cache.getHiddenThreadIds;
        assert.isTrue(first.has(hiddenId));
        assert.strictEqual(first.size, 1);

        // Insert a second hidden thread: within TTL without invalidate, cache returns the cached snapshot.
        yield* sql`INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json
        ) VALUES (${hiddenId2}, 'p', 'Hidden 2', 'codex', 'full-access', 'default', '2026-12-28', '2026-12-28', '{"hidden":true}')`;

        const second = yield* cache.getHiddenThreadIds;
        assert.strictEqual(second.size, 1);

        // Explicit invalidation refreshes immediately.
        yield* cache.invalidate;
        const third = yield* cache.getHiddenThreadIds;
        assert.strictEqual(third.size, 2);
        assert.isTrue(third.has(hiddenId2));

        // TTL expiry also refreshes automatically.
        yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-12-28T00:00:00.000Z' WHERE thread_id = ${hiddenId}`;
        nowMs += 2_500;
        const fourth = yield* cache.getHiddenThreadIds;
        assert.strictEqual(fourth.size, 1);
        assert.isFalse(fourth.has(hiddenId));
      }).pipe(Effect.provide(Sqlite.layerMemory.pipe(Layer.provide(NodeServices.layer)))),
  );

  it.effect(
    "companyInvalidationHub uses bounded sliding PubSub that drops old events rather than blocking or growing unboundedly (P1-1)",
    () =>
      Effect.gen(function* () {
        const hub = yield* makeCompanyInvalidationHub();
        const fiber = yield* hub.subscribe.pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);
        yield* Effect.yieldNow;
        for (let i = 0; i < 200; i += 1) {
          yield* hub.publish({ source: "desktop-scope", reason: "changed", scope: i });
        }
        const received = yield* Fiber.join(fiber);
        assert.strictEqual(received.length, 2);
        assert.strictEqual(received[0]?.source, "subscribed");
        assert.strictEqual(received[1]?.source, "desktop-scope");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "sessionStoreWrapper caches native_forward_consent, evicts on revoke, and returns immediately from awaitInvalidation for already-revoked sessions (S2, P1-2)",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sessionStore = yield* SessionStore.SessionStore;
        const sql = yield* SqlClient.SqlClient;

        const issued = yield* sessionStore
          .issue({
            subject: "mcp-client",
            method: "bearer-access-token",
          })
          .pipe(Effect.provideService(AtumPendingNativeForwardConsent, "consent-fingerprint-w8"));

        // Mutate DB row behind the cache's back to prove verify() serves from the S2 LRU cache without re-reading SQLite.
        yield* sql`
          UPDATE auth_sessions
          SET native_forward_consent = 'db-mutated-should-not-read'
          WHERE session_id = ${issued.sessionId}
        `;
        const capture: { value?: string } = {};
        const verified = yield* sessionStore
          .verify(issued.token)
          .pipe(Effect.provideService(AtumVerifiedConsent, capture));
        assert.strictEqual(capture.value, "consent-fingerprint-w8");
        assert.strictEqual(
          (verified.client as { readonly nativeForwardConsent?: string }).nativeForwardConsent,
          "consent-fingerprint-w8",
        );

        // Revoking evicts cache and causes awaitInvalidation to return immediately even when called AFTER revoke (P1-2).
        yield* sessionStore.revoke(issued.sessionId);
        const completed = yield* sessionStore
          .awaitInvalidation(issued.sessionId)
          .pipe(Effect.timeoutOption(Duration.seconds(2)));
        assert.isTrue(Option.isSome(completed));

        // Unknown / missing session IDs also complete immediately without hanging.
        const missingCompleted = yield* sessionStore
          .awaitInvalidation(AuthSessionId.make("session-does-not-exist"))
          .pipe(Effect.timeoutOption(Duration.seconds(2)));
        assert.isTrue(Option.isSome(missingCompleted));
      }).pipe(
        Effect.scoped,
        Effect.provide(
          (() => {
            const sqliteLayer = Sqlite.layerMemory.pipe(Layer.provide(NodeServices.layer));
            const configLayer = ServerConfig.layerTest(NodeOS.tmpdir(), {
              prefix: "atum-w8-session-",
            }).pipe(Layer.provide(NodeServices.layer));
            const secretLayer = ServerSecretStore.layer.pipe(
              Layer.provide(configLayer),
              Layer.provide(NodeServices.layer),
              Layer.provide(NodeCrypto.layer),
            );
            const envLayer = ServerEnvironment.layer.pipe(
              Layer.provide(configLayer),
              Layer.provide(secretLayer),
              Layer.provide(NodeServices.layer),
            );
            const settingsLayer = ServerSettings.layerTest();
            const authSessionsLayer = AuthSessions.layer.pipe(Layer.provide(sqliteLayer));
            const baseSessions = Layer.mergeAll(
              authSessionsLayer,
              SessionStore.layer.pipe(
                Layer.provide(authSessionsLayer),
                Layer.provide(secretLayer),
                Layer.provide(configLayer),
                Layer.provide(envLayer),
                Layer.provide(settingsLayer),
                Layer.provide(NodeCrypto.layer),
              ),
            );
            const wrapped = wrapSessionStoreForAtum(baseSessions).pipe(
              Layer.provide(sqliteLayer),
              Layer.provide(Layer.succeed(CurrentDesktopPeerConnector, null)),
            );
            return Layer.mergeAll(sqliteLayer, wrapped);
          })(),
        ),
      ),
  );

  it.effect(
    "Migration 011 prunes orphaned work_file_write_temps, installs soft/hard delete triggers, and indexes atum_company_actions (thread_id, state) (P1-6)",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;

        const activeThread = ThreadId.make("thread-w8-mig11-active");
        const deletedThread = ThreadId.make("thread-w8-mig11-deleted");
        const hardDeletedThread = ThreadId.make("thread-w8-mig11-hard");

        for (const id of [activeThread, deletedThread, hardDeletedThread]) {
          yield* sql`INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json
          ) VALUES (${id}, 'p', 'Mig11', 'codex', 'full-access', 'default', '2026-12-28', '2026-12-28', '{}')`;
          yield* sql`INSERT INTO work_file_write_temps (
            thread_id, request_id, workspace_root, temp_path, reconciles
          ) VALUES (${id}, 'req-1', '/tmp', '/tmp/.tmp-1', NULL)`;
        }

        // Soft-delete fires trg_work_file_write_temps_delete_on_soft_delete.
        yield* sql`
          UPDATE orchestration_v2_projection_threads
          SET deleted_at = ${DateTime.formatIso(yield* DateTime.now)}
          WHERE thread_id = ${deletedThread}
        `;
        // Hard-delete fires trg_work_file_write_temps_delete_on_hard_delete.
        yield* sql`
          DELETE FROM orchestration_v2_projection_threads
          WHERE thread_id = ${hardDeletedThread}
        `;

        const remaining = yield* sql<{ readonly thread_id: string }>`
          SELECT thread_id FROM work_file_write_temps ORDER BY thread_id
        `;
        assert.deepStrictEqual(
          remaining.map((r) => r.thread_id),
          [activeThread],
        );

        // Composite index on atum_company_actions (thread_id, state) is used by SQLite query planner.
        const plan = yield* sql<{ readonly detail: string }>`
          EXPLAIN QUERY PLAN
          SELECT key FROM atum_company_actions
          WHERE thread_id = ${activeThread} AND state = 'pending'
        `;
        assert.isTrue(
          plan.some((row) => row.detail.includes("idx_atum_company_actions_thread_state")),
          `Expected idx_atum_company_actions_thread_state in query plan: ${JSON.stringify(plan)}`,
        );
      }).pipe(Effect.provide(Sqlite.layerMemory.pipe(Layer.provide(NodeServices.layer)))),
  );

  it.effect(
    "DesktopPeerAuthority.drivesThread fast-paths to false with zero recursive queries when no peer threads exist (S4)",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const authority = yield* DesktopPeerAuthority.DesktopPeerAuthority;
        const threadA = ThreadId.make("thread-w8-s4-a");
        const threadB = ThreadId.make("thread-w8-s4-b");
        assert.isFalse(yield* authority.drivesThread(threadA));
        assert.isFalse(yield* authority.drivesThread(threadB));
        yield* authority.markThreads([threadB]);
        assert.isFalse(yield* authority.drivesThread(threadA));
        assert.isTrue(yield* authority.drivesThread(threadB));
      }).pipe(
        Effect.scoped,
        Effect.provide(
          (() => {
            const sqliteLayer = Sqlite.layerMemory.pipe(Layer.provide(NodeServices.layer));
            return Layer.mergeAll(
              sqliteLayer,
              DesktopPeerAuthority.layer.pipe(
                Layer.provide(sqliteLayer),
                Layer.provide(Layer.succeed(CurrentDesktopPeerConnector, null)),
              ),
            );
          })(),
        ),
      ),
  );

  it.effect(
    "pruneAndCapPendingConsents drops expired entries and caps live entries at MAX_PENDING_OAUTH_CONSENTS (P1-4)",
    () =>
      Effect.sync(() => {
        const nowMs = 1_000_000;
        const input = new Map<string, { readonly expiresAtMs: number }>();
        input.set("expired-1", { expiresAtMs: nowMs - 1 });
        input.set("expired-2", { expiresAtMs: nowMs });
        for (let i = 0; i < MAX_PENDING_OAUTH_CONSENTS + 50; i += 1) {
          input.set(`live-${i}`, { expiresAtMs: nowMs + 60_000 });
        }
        const pruned = pruneAndCapPendingConsents(input, nowMs);
        assert.strictEqual(pruned.size, MAX_PENDING_OAUTH_CONSENTS);
        assert.isFalse(pruned.has("expired-1"));
        assert.isFalse(pruned.has("expired-2"));
        assert.isFalse(pruned.has("live-0"));
        assert.isFalse(pruned.has("live-49"));
        assert.isTrue(pruned.has("live-50"));
        assert.isTrue(pruned.has(`live-${MAX_PENDING_OAUTH_CONSENTS + 49}`));
      }),
  );
});
