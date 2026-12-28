// oxlint-disable effecttsgo/node-builtin-import -- Verifies on-disk hash-gated Pi extension writes and SQLite indexes.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { AuthSessionId, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  PI_T3_MCP_EXTENSION_FILENAME,
  PI_T3_MCP_EXTENSION_SOURCE,
} from "./piMcpExtensionSource.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { prepareWorkStarter } from "../project/workStarter.ts";
import * as WorkPanelService from "../project/WorkPanelService.ts";
import { wrapFileSystemForAtumPiExtension } from "../provider/Drivers/AtumPiDriver.ts";
import * as DesktopPeerAuthority from "./desktopPeer/authority.ts";
import { CurrentDesktopPeerConnector } from "./desktopPeer/connector.ts";
import type { DesktopPeerBinding } from "./desktopPeer/protocol.ts";

const makeBinding = (overrides: Partial<DesktopPeerBinding> = {}): DesktopPeerBinding => ({
  assertionId: "assertion-w7-1",
  owner: "owner-w7",
  callerKind: "desktop",
  callerId: "caller-mac-1",
  callerEnrollmentEpoch: 1,
  targetDeviceId: "target-mac-1",
  targetEnrollmentEpoch: 1,
  targetRouteEpoch: 1,
  targetEnvironmentId: "env-w7",
  expiresAt: 1_800_000_000_000,
  ...overrides,
});

describe("Wave 7 hardening invariants (S1-S7, P1-WP-1..2, P1-DP-1..3)", () => {
  it.effect("publishes a complete starter without replacing an existing file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const folder = yield* fs.makeTempDirectoryScoped();
      const file = NodePath.join(folder, "Untitled.docx");
      yield* fs.writeFileString(file, "existing");
      yield* prepareWorkStarter(folder, "docx").pipe(Effect.flip);
      assert.equal(yield* fs.readFileString(file), "existing");
      assert.isFalse(
        (yield* fs.readDirectory(folder)).some((name) => name.startsWith(".atum-starter-")),
      );
      const fresh = yield* fs.makeTempDirectoryScoped();
      yield* prepareWorkStarter(fresh, "docx");
      assert.isTrue((yield* fs.readFile(NodePath.join(fresh, "Untitled.docx"))).length > 100);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "Migration 010 installs hidden-thread and desktop-peer secondary indexes used by SQLite query planner (S1, S2)",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;

        const indexes = yield* sql<{ readonly name: string }>`
          SELECT name FROM sqlite_master
          WHERE type = 'index'
            AND name IN (
              'idx_atum_work_threads_hidden',
              'idx_atum_desktop_peer_bindings_active',
              'idx_atum_desktop_peer_bindings_expires'
            )
          ORDER BY name
        `;
        assert.deepStrictEqual(
          indexes.map((row) => row.name),
          [
            "idx_atum_desktop_peer_bindings_active",
            "idx_atum_desktop_peer_bindings_expires",
            "idx_atum_work_threads_hidden",
          ],
        );

        const hiddenPlan = yield* sql<{ readonly detail: string }>`
          EXPLAIN QUERY PLAN
          SELECT thread_id
          FROM orchestration_v2_projection_threads
          WHERE CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.hidden') END = 1
        `;
        assert.isTrue(
          hiddenPlan.some((row) => row.detail.includes("idx_atum_work_threads_hidden")),
          `Expected idx_atum_work_threads_hidden in plan: ${JSON.stringify(hiddenPlan)}`,
        );

        const peerPlan = yield* sql<{ readonly detail: string }>`
          EXPLAIN QUERY PLAN
          SELECT * FROM atum_desktop_peer_bindings
          WHERE owner = 'owner-w7' AND target_device_id = 'target-mac-1' AND revoked_at IS NULL
        `;
        assert.isTrue(
          peerPlan.some((row) => row.detail.includes("idx_atum_desktop_peer_bindings_active")),
          `Expected idx_atum_desktop_peer_bindings_active in plan: ${JSON.stringify(peerPlan)}`,
        );
      }).pipe(Effect.provide(Sqlite.layerMemory.pipe(Layer.provide(NodeServices.layer)))),
  );

  it.effect(
    "WorkPanelService.subscribeStream attaches PubSubs before snapshot read, emits synchronized, and never drops events fired during subscribe (P1-WP-1, P1-WP-2, S7)",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;
        const service = yield* WorkPanelService.WorkPanelService;
        const threadId = ThreadId.make("thread-w7-panel-race");

        yield* sql`INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json
        ) VALUES (${threadId}, 'p', 'Doc', 'codex', 'full-access', 'default', '2026-12-28', '2026-12-28', '{}')`;

        // Subscribe on a brand-new thread and publish an open-file request INSIDE onSubscribed.
        // Because PubSubs attach eagerly before snapshot read + onSubscribed, the open event MUST NOT be dropped.
        const events = yield* service
          .subscribeStream(
            threadId,
            service
              .publishOpenFile({
                requestId: "req-w7-race-1",
                threadId,
                relativePath: "Report.docx",
              })
              .pipe(
                Effect.andThen(
                  service.applyFileRename({
                    threadId,
                    from: "Report.docx",
                    to: "Revised.docx",
                    commit: (save) => save,
                  }),
                ),
                Effect.orDie,
                Effect.asVoid,
              ),
          )
          .pipe(Stream.take(5), Stream.runCollect);

        const kinds = events.map((event) => event.kind);
        assert.strictEqual(kinds[0], "synchronized");
        assert.include(kinds, "work-panel-open");
        assert.include(kinds, "work-panel-state");

        assert.include(kinds, "work-panel-renamed");
        yield* sql`UPDATE work_thread_view_state SET state_json = replace(state_json, 'Revised.docx', 'Restored.docx') WHERE thread_id = ${threadId}`;
        assert.include(JSON.stringify(yield* service.getState(threadId)), "Restored.docx");

        // Soft-deleting the thread invalidates the write-through LRU cache cleanly (S7).
        yield* sql`
          UPDATE orchestration_v2_projection_threads
          SET deleted_at = '2026-12-28T00:00:00.000Z'
          WHERE thread_id = ${threadId}
        `;
        assert.isUndefined(yield* service.getState(threadId));
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Sqlite.layerMemory,
            WorkPanelService.layerSql.pipe(Layer.provide(Sqlite.layerMemory)),
          ).pipe(Layer.provide(NodeServices.layer)),
        ),
      ),
  );

  it.effect(
    "DesktopPeerAuthority closes bindGrant/revokeMatching TOCTOU, enforces bindSession expiry, avoids spurious admit unavailable, and fast-paths drivesThread (P1-DP-1..3, S3)",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const authority = yield* DesktopPeerAuthority.DesktopPeerAuthority;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TEMP TABLE issued_grants (id TEXT PRIMARY KEY)`;

        // S3: drivesThread returns false with empty table and flips cleanly after markThreads.
        const t1 = ThreadId.make("thread-w7-peer-1");
        assert.isFalse(yield* authority.drivesThread(t1));
        assert.isFalse(yield* authority.drivesThread(t1));
        yield* authority.markThreads([t1]);
        assert.isTrue(yield* authority.drivesThread(t1));

        // P1-DP-1: revocation arriving while issueGrant is in flight causes bindGrant to return None.
        const issueStarted = yield* Deferred.make<void>();
        const releaseIssue = yield* Deferred.make<void>();
        const now = yield* Clock.currentTimeMillis;
        const bindingToctou = makeBinding({
          assertionId: "assertion-w7-toctou",
          expiresAt: now + 60_000,
        });
        const bindFiber = yield* authority
          .bindGrant(
            bindingToctou,
            Effect.gen(function* () {
              yield* sql`INSERT INTO issued_grants VALUES ('grant-toctou-1')`;
              yield* Deferred.succeed(issueStarted, undefined);
              yield* Deferred.await(releaseIssue);
              return { id: "grant-toctou-1" };
            }),
          )
          .pipe(Effect.forkChild);

        yield* Deferred.await(issueStarted);
        // Fork revokeMatching because bindGrant holds SQLite's single-connection transaction;
        // revokeMatching updates `notices` synchronously before hitting SQLite, closing the TOCTOU window.
        const revokeFiber = yield* authority
          .revokeMatching({
            owner: bindingToctou.owner,
            targetDeviceId: bindingToctou.targetDeviceId,
            callerId: null,
            keep: null,
            issuedBefore: now + 10_000,
            reason: "device_removed",
          })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Effect.yieldNow;
        yield* Deferred.succeed(releaseIssue, undefined);
        const boundToctou = yield* Fiber.join(bindFiber);
        yield* Fiber.join(revokeFiber);
        assert.isTrue(Option.isNone(boundToctou));
        assert.deepStrictEqual(yield* sql`SELECT * FROM issued_grants`, []);

        // P1-DP-2: bindSession rejects already-expired bindings even if not yet revoked.
        const expiredBinding = makeBinding({
          assertionId: "assertion-w7-expired",
          owner: "other-owner",
          targetDeviceId: "other-target",
          expiresAt: now - 1_000,
        });
        const issuedExpired = yield* authority.bindGrant(
          expiredBinding,
          Effect.succeed({ id: "grant-expired-1" }),
        );
        assert.isTrue(Option.isSome(issuedExpired));
        const bindExpiredError = yield* authority
          .bindSession("grant-expired-1", AuthSessionId.make("session-expired-1"))
          .pipe(Effect.flip);
        assert.strictEqual(bindExpiredError._tag, "DesktopPeerBindingLostError");

        // P1-DP-3: concurrent admit burst on a healthy connector never produces spurious `unavailable`.
        const liveBinding = makeBinding({
          assertionId: "assertion-w7-live",
          owner: "live-owner",
          targetDeviceId: "live-target",
          expiresAt: now + 60_000,
        });
        assert.isTrue(
          Option.isSome(
            yield* authority.bindGrant(liveBinding, Effect.succeed({ id: "grant-live-1" })),
          ),
        );
        const admissions = yield* Effect.all(
          Array.from({ length: 8 }, () => authority.admit({ grantId: "grant-live-1" }, "http")),
          { concurrency: "unbounded" },
        );
        for (const result of admissions) {
          assert.strictEqual(result.status, "current");
        }
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            Sqlite.layerMemory,
            DesktopPeerAuthority.layer.pipe(
              Layer.provide(Sqlite.layerMemory),
              Layer.provide(
                Layer.succeed(CurrentDesktopPeerConnector, {
                  check: () => Effect.succeed({ status: "current" as const }),
                  verify: () => Effect.succeed({ ok: false as const, status: 403 as const }),
                }),
              ),
            ),
          ).pipe(Layer.provide(NodeServices.layer)),
        ),
      ),
  );

  it.effect(
    "AtumPiDriver hash-gated extension write skips redundant writes when content matches (S5)",
    () =>
      Effect.gen(function* () {
        const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-w7-pi-hash-"));
        try {
          const baseFs = yield* FileSystem.FileSystem;
          let underlyingWrites = 0;
          const countingFs: FileSystem.FileSystem = {
            ...baseFs,
            writeFileString: ((filePath: string, data: string, options?: unknown) => {
              underlyingWrites += 1;
              return baseFs.writeFileString(
                filePath,
                data,
                options as Parameters<FileSystem.FileSystem["writeFileString"]>[2],
              );
            }) as FileSystem.FileSystem["writeFileString"],
          };
          const gatedFs = wrapFileSystemForAtumPiExtension(countingFs);
          const extPath = NodePath.join(dir, PI_T3_MCP_EXTENSION_FILENAME);
          yield* gatedFs.writeFileString(extPath, "ignored upstream source");
          assert.strictEqual(underlyingWrites, 1);
          assert.strictEqual(NodeFS.readFileSync(extPath, "utf8"), PI_T3_MCP_EXTENSION_SOURCE);

          // Matching bytes skip the write, even across wrappers.
          yield* gatedFs.writeFileString(extPath, "ignored upstream source");
          assert.strictEqual(underlyingWrites, 1);

          // A fresh wrapper reading the matching file from disk also skips rewriting it.
          const freshGatedFs = wrapFileSystemForAtumPiExtension(countingFs);
          yield* freshGatedFs.writeFileString(extPath, "ignored upstream source");
          assert.strictEqual(underlyingWrites, 1);
          yield* baseFs.remove(extPath);
          yield* gatedFs.writeFileString(extPath, "ignored upstream source");
          assert.strictEqual(underlyingWrites, 2);
          assert.strictEqual(NodeFS.readFileSync(extPath, "utf8"), PI_T3_MCP_EXTENSION_SOURCE);
        } finally {
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
