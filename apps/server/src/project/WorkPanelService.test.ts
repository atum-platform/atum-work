// oxlint-disable effecttsgo/node-builtin-import -- Uses temporary on-disk SQLite files to verify durability across DB reopen/restart.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ThreadId,
  WORK_THREAD_VIEW_STATE_MAX_BYTES,
  WORK_THREAD_VIEW_STATE_MAX_FILES,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { runMigrations } from "../persistence/Migrations.ts";
import { layerFromPath } from "../persistence/Sqlite.ts";
import * as WorkPanelService from "./WorkPanelService.ts";

const makeTempDbPath = () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-work-panel-svc-"));
  return {
    dir,
    dbPath: NodePath.join(dir, "statev2.sqlite"),
    cleanup: () => NodeFS.rmSync(dir, { recursive: true, force: true }),
  };
};

const makeSqliteWorkPanelLayer = (dbPath: string) => {
  const sqlite = layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer));
  return Layer.mergeAll(sqlite, WorkPanelService.layerSql.pipe(Layer.provide(sqlite)));
};

const seedThread = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_threads (
     thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json
  ) VALUES (${threadId}, 'p', 'Deck', 'codex', 'full-access', 'default', '2026-12-13', '2026-12-13', '{}')`;
  });

describe("WorkPanelService (W1b SQLite-backed durable state & presence)", () => {
  it.effect("persists ThreadWorkspaceState across SQLite DB reopen / server restart", () =>
    Effect.gen(function* () {
      const tmp = makeTempDbPath();
      const threadId = ThreadId.make("thread-w1b-persist-1");
      try {
        // Session 1: migrate, write state, verify revision increments.
        yield* Effect.gen(function* () {
          yield* runMigrations();
          yield* seedThread(threadId);
          const service = yield* WorkPanelService.WorkPanelService;
          const res1 = yield* service.reportState("conn-1", {
            threadId,
            windowId: "win-1",
            baseRevision: 0,
            seq: 1,
            patch: {
              panel: {
                isOpen: true,
                maximized: false,
                widthPx: 640,
                activeSurfaceId: "file:decks/Q4 Investor Pitch.pptx",
                surfaces: [
                  {
                    id: "file:decks/Q4 Investor Pitch.pptx",
                    kind: "file",
                    relativePath: "decks/Q4 Investor Pitch.pptx",
                    documentTitle: "Q4 Investor Pitch",
                  },
                  {
                    id: "file:models/Q4 Budget.xlsx",
                    kind: "file",
                    relativePath: "models/Q4 Budget.xlsx",
                  },
                ],
              },
              files: {
                "decks/Q4 Investor Pitch.pptx": {
                  slide: 7,
                  slideCount: 14,
                  zoom: 1.25,
                  mode: "view",
                  documentTitle: "Q4 Investor Pitch",
                },
                "models/Q4 Budget.xlsx": {
                  sheet: "Summary",
                  scroll: { x: 0, y: 120 },
                  mode: "view",
                },
              },
            },
          });
          assert.deepEqual(res1, { revision: 1 });
        }).pipe(Effect.provide(makeSqliteWorkPanelLayer(tmp.dbPath)));

        // Session 2: fresh WorkPanelService + reopened SQLite file (simulating Work server restart).
        yield* Effect.gen(function* () {
          const service = yield* WorkPanelService.WorkPanelService;
          const restored = yield* service.getState(threadId);
          assert.isDefined(restored);
          assert.equal(restored?.revision, 1);
          assert.equal(restored?.version, 1);
          assert.equal(restored?.panel.isOpen, true);
          assert.equal(restored?.panel.widthPx, 640);
          assert.equal(restored?.panel.activeSurfaceId, "file:decks/Q4 Investor Pitch.pptx");
          assert.equal(restored?.panel.surfaces.length, 2);
          assert.equal(restored?.files["decks/Q4 Investor Pitch.pptx"]?.slide, 7);
          assert.equal(restored?.files["decks/Q4 Investor Pitch.pptx"]?.slideCount, 14);
          assert.equal(restored?.files["decks/Q4 Investor Pitch.pptx"]?.zoom, 1.25);
          assert.equal(restored?.files["models/Q4 Budget.xlsx"]?.sheet, "Summary");

          // One service, two jobs: getContext derives ActivePanelContext from persisted state.
          const ctx = yield* service.getContext(threadId);
          assert.deepEqual(ctx, {
            isOpen: true,
            activeSurfaceId: "file:decks/Q4 Investor Pitch.pptx",
            activeFile: {
              relativePath: "decks/Q4 Investor Pitch.pptx",
              slideIndex: 7,
              slideCount: 14,
            },
            openFilePaths: ["decks/Q4 Investor Pitch.pptx", "models/Q4 Budget.xlsx"],
          });

          // Presence was NOT persisted across restart.
          const presence = yield* service.getPresence(threadId);
          assert.equal(presence.size, 0);
        }).pipe(Effect.provide(makeSqliteWorkPanelLayer(tmp.dbPath)));
      } finally {
        tmp.cleanup();
      }
    }),
  );

  it.effect(
    "enforces strict baseRevision CAS, duplicate seq idempotency, per-connection presence isolation, and disconnect cleanup",
    () =>
      Effect.gen(function* () {
        const tmp = makeTempDbPath();
        const threadId = ThreadId.make("thread-w1b-cas-1");
        try {
          yield* Effect.gen(function* () {
            yield* runMigrations();
            yield* seedThread(threadId);
            const service = yield* WorkPanelService.WorkPanelService;

            // Connection A writes revision 0 -> 1.
            const first = yield* service.reportState("conn-A", {
              threadId,
              windowId: "win-A",
              baseRevision: 0,
              seq: 1,
              patch: {
                panel: {
                  isOpen: true,
                  maximized: false,
                  activeSurfaceId: "file:a.pptx",
                  surfaces: [
                    { id: "file:a.pptx", kind: "file", relativePath: "a.pptx" },
                    { id: "file:b.xlsx", kind: "file", relativePath: "b.xlsx" },
                  ],
                },
                files: {
                  "a.pptx": { slide: 3, slideCount: 10 },
                },
                presence: {
                  activeSurfaceId: "file:a.pptx",
                  selection: "Slide 3 title",
                },
              },
            });
            assert.deepEqual(first, { revision: 1 });

            const catchUp = yield* service
              .subscribeState(threadId, 0)
              .pipe(Stream.take(1), Stream.runCollect);
            assert.equal(catchUp[0]?.revision, 1);
            // Duplicate seq on Connection A is idempotent (no revision bump, no stale error).
            const dup = yield* service.reportState("conn-A", {
              threadId,
              windowId: "win-A",
              baseRevision: 0,
              seq: 1,
              patch: {
                files: { "a.pptx": { slide: 9, slideCount: 10 } },
              },
            });
            assert.deepEqual(dup, { revision: 1 });
            const afterDup = yield* service.getState(threadId);
            assert.equal(afterDup?.files["a.pptx"]?.slide, 3);

            // Connection B reports with stale baseRevision=0 -> rejected with { stale: true, revision: 1, state }.
            const stale = yield* service.reportState("conn-B", {
              threadId,
              windowId: "win-B",
              baseRevision: 0,
              seq: 1,
              patch: {
                files: { "b.xlsx": { sheet: "Revenue" } },
              },
            });
            assert.equal("stale" in stale && stale.stale, true);
            assert.equal(stale.revision, 1);
            if ("stale" in stale) {
              assert.equal(stale.state.files["a.pptx"]?.slide, 3);
            }

            // Connection B rebases onto baseRevision=1 and retries with seq=2 -> succeeds with revision 2.
            const rebased = yield* service.reportState("conn-B", {
              threadId,
              windowId: "win-B",
              baseRevision: 1,
              seq: 2,
              patch: {
                files: { "b.xlsx": { sheet: "Revenue" } },
                presence: {
                  activeSurfaceId: "file:b.xlsx",
                  selection: "Revenue!B2:D9",
                },
              },
            });
            assert.deepEqual(rebased, { revision: 2 });

            const other = ThreadId.make("concurrent-thread");
            yield* seedThread(other);
            assert.deepEqual(
              yield* service.reportState("conn-A", {
                threadId: other,
                windowId: "win-A",
                baseRevision: 0,
                seq: 4,
                patch: { files: { "c.xlsx": { sheet: "Summary", selection: "private" } } },
              }),
              { revision: 1 },
            );
            assert.isUndefined((yield* service.getState(other))?.files["c.xlsx"]?.selection);
            assert.deepEqual(
              yield* service.reportState("conn-A", {
                threadId,
                windowId: "win-A",
                baseRevision: 2,
                seq: 3,
                patch: { presence: { activeSurfaceId: "file:a.pptx", selection: "Slide 3 title" } },
              }),
              { revision: 2 },
            );
            // Both connections have isolated presence (independent active tab & selection).
            const presence = yield* service.getPresence(threadId);
            assert.equal(presence.size, 2);
            assert.equal(presence.get("conn-A")?.windowId, "win-A");
            assert.equal(presence.get("conn-A")?.activeSurfaceId, "file:a.pptx");
            assert.equal(presence.get("conn-A")?.selection, "Slide 3 title");
            assert.equal(presence.get("conn-B")?.windowId, "win-B");
            assert.equal(presence.get("conn-B")?.activeSurfaceId, "file:b.xlsx");
            assert.equal(presence.get("conn-B")?.selection, "Revenue!B2:D9");

            // Per-connection context lookup reflects that exact connection's tab & selection.
            const ctxA = yield* service.getContext(threadId, "conn-A");
            const ctxB = yield* service.getContext(threadId, "conn-B");
            assert.equal(ctxA?.activeFile?.relativePath, "a.pptx");
            assert.equal(ctxA?.activeFile?.selection, "Slide 3 title");
            assert.equal(ctxB?.activeFile?.relativePath, "b.xlsx");
            assert.equal(ctxB?.activeFile?.selection, "Revenue!B2:D9");

            // Presence-only update does not bump persisted revision.
            const presenceOnly = yield* service.reportState("conn-B", {
              threadId,
              windowId: "win-B",
              baseRevision: 2,
              seq: 3,
              patch: {
                presence: {
                  activeSurfaceId: "file:b.xlsx",
                  selection: "Revenue!C4:C10",
                },
              },
            });
            assert.deepEqual(presenceOnly, { revision: 2 });
            assert.equal(
              (yield* service.getPresence(threadId)).get("conn-B")?.selection,
              "Revenue!C4:C10",
            );

            // Disconnect cleanup removes only conn-A's presence, keeping conn-B intact.
            yield* service.disconnectConnection("conn-A");
            const afterDisconnect = yield* service.getPresence(threadId);
            assert.equal(afterDisconnect.size, 1);
            assert.isUndefined(afterDisconnect.get("conn-A"));
            assert.equal(afterDisconnect.get("conn-B")?.windowId, "win-B");
          }).pipe(Effect.provide(makeSqliteWorkPanelLayer(tmp.dbPath)));
        } finally {
          tmp.cleanup();
        }
      }),
  );

  it.effect("enforces 32-entry files LRU cap and 64 KiB max state_json cap", () =>
    Effect.gen(function* () {
      const tmp = makeTempDbPath();
      const threadId = ThreadId.make("thread-w1b-caps-1");
      try {
        yield* Effect.gen(function* () {
          yield* runMigrations();
          yield* seedThread(threadId);
          const service = yield* WorkPanelService.WorkPanelService;
          const sql = yield* SqlClient.SqlClient;

          // Insert 36 file entries across reports while keeping file-00 open.
          const filesBatch: Record<string, { readonly page: number }> = {};
          for (let i = 0; i < 36; i += 1) {
            filesBatch[`docs/doc-${String(i).padStart(2, "0")}.pdf`] = { page: i + 1 };
          }
          const res = yield* service.reportState("conn-caps", {
            threadId,
            windowId: "win-caps",
            baseRevision: 0,
            seq: 1,
            patch: {
              panel: {
                isOpen: true,
                maximized: false,
                activeSurfaceId: "file:docs/doc-00.pdf",
                surfaces: [
                  {
                    id: "file:docs/doc-00.pdf",
                    kind: "file",
                    relativePath: "docs/doc-00.pdf",
                  },
                ],
              },
              files: filesBatch,
            },
          });
          assert.deepEqual(res, { revision: 1 });
          const state = yield* service.getState(threadId);
          assert.isDefined(state);
          const keys = Object.keys(state?.files ?? {});
          assert.equal(keys.length, WORK_THREAD_VIEW_STATE_MAX_FILES);
          // Open tab file-00 was protected from eviction, while oldest non-open entries were evicted.
          assert.include(keys, "docs/doc-00.pdf");
          assert.notInclude(keys, "docs/doc-01.pdf");
          assert.include(keys, "docs/doc-35.pdf");

          // Oversized payload (> 64 KiB on an open file) is rejected with payload_too_large.
          const hugeSelection = "x".repeat(WORK_THREAD_VIEW_STATE_MAX_BYTES + 2_048);
          const tooBig = yield* service
            .reportState("conn-caps", {
              threadId,
              windowId: "win-caps",
              baseRevision: 1,
              seq: 2,
              patch: {
                files: {
                  "docs/doc-00.pdf": {
                    page: 1,
                    selection: hugeSelection,
                  },
                },
              },
            })
            .pipe(Effect.flip);
          assert.equal(tooBig._tag, "WorkPanelReportError");
          assert.equal(tooBig.code, "payload_too_large");

          // Verify SQLite row stays under 64 KiB and remains at revision 1.
          const rows = yield* sql<{ readonly revision: number; readonly state_json: string }>`
            SELECT revision, state_json FROM work_thread_view_state WHERE thread_id = ${threadId}
          `;
          assert.equal(rows.length, 1);
          assert.equal(rows[0]?.revision, 1);
          assert.isAtMost(
            Buffer.byteLength(rows[0]?.state_json ?? "", "utf8"),
            WORK_THREAD_VIEW_STATE_MAX_BYTES,
          );
        }).pipe(Effect.provide(makeSqliteWorkPanelLayer(tmp.dbPath)));
      } finally {
        tmp.cleanup();
      }
    }),
  );

  it.effect("deletes work_thread_view_state cleanly on thread deletion (trigger & service)", () =>
    Effect.gen(function* () {
      const tmp = makeTempDbPath();
      const threadSoft = ThreadId.make("thread-w1b-del-soft");
      const threadDirect = ThreadId.make("thread-w1b-del-direct");
      try {
        yield* Effect.gen(function* () {
          yield* runMigrations();
          yield* seedThread(threadDirect);
          const service = yield* WorkPanelService.WorkPanelService;
          const sql = yield* SqlClient.SqlClient;
          const now = "2026-12-13T12:00:00.000Z";

          // Seed parent projection row for soft-delete trigger verification.
          yield* sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode,
              interaction_mode, active_provider_thread_id, created_at, updated_at,
              archived_at, deleted_at, payload_json
            ) VALUES (
              ${threadSoft}, 'proj-del', 'Temp', 'codex', 'full-access',
              'default', NULL, ${now}, ${now},
              NULL, NULL, '{}'
            )
          `;

          yield* service.reportState("conn-del", {
            threadId: threadSoft,
            windowId: "win-del",
            baseRevision: 0,
            seq: 1,
            patch: {
              panel: {
                isOpen: true,
                maximized: false,
                activeSurfaceId: "file:memo.docx",
                surfaces: [{ id: "file:memo.docx", kind: "file", relativePath: "memo.docx" }],
              },
            },
          });
          yield* service.reportState("conn-del", {
            threadId: threadDirect,
            windowId: "win-del",
            baseRevision: 0,
            seq: 1,
            patch: {
              panel: {
                isOpen: true,
                maximized: false,
                activeSurfaceId: "file:deck.pptx",
                surfaces: [{ id: "file:deck.pptx", kind: "file", relativePath: "deck.pptx" }],
              },
            },
          });

          // Soft-deleting threadSoft in orchestration_v2_projection_threads triggers automatic row deletion.
          yield* sql`
            UPDATE orchestration_v2_projection_threads
            SET deleted_at = ${now}
            WHERE thread_id = ${threadSoft}
          `;
          assert.isUndefined(yield* service.getState(threadSoft));

          const late = {
            threadId: threadSoft,
            windowId: "late",
            baseRevision: 0,
            seq: 7,
            patch: {
              files: { "memo.docx": { page: 2 } },
              presence: { activeSurfaceId: "file:memo.docx" },
            },
          };
          yield* service.reportState("late", late).pipe(Effect.flip);
          assert.isUndefined(yield* service.getState(threadSoft));
          yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = NULL WHERE thread_id = ${threadSoft}`;
          yield* sql`CREATE TRIGGER fail_save BEFORE INSERT ON work_thread_view_state BEGIN SELECT RAISE(ABORT, 'write failed'); END`;
          assert.equal(
            (yield* service.reportState("late", late).pipe(Effect.flip)).code,
            "unavailable",
          );
          assert.isFalse((yield* service.getPresence(threadSoft)).has("late"));
          yield* sql`DROP TRIGGER fail_save`;
          assert.deepEqual(yield* service.reportState("late", late), { revision: 1 });
          yield* sql`DELETE FROM orchestration_v2_projection_threads WHERE thread_id = ${threadSoft}`;
          yield* service.reportState("late", { ...late, seq: 8 }).pipe(Effect.flip);
          assert.isUndefined(yield* service.getState(threadSoft));

          // Direct service deletion deletes DB row and live presence for threadDirect.
          yield* service.deleteThread(threadDirect);
          assert.isUndefined(yield* service.getState(threadDirect));
          assert.equal((yield* service.getPresence(threadDirect)).size, 0);
        }).pipe(Effect.provide(makeSqliteWorkPanelLayer(tmp.dbPath)));
      } finally {
        tmp.cleanup();
      }
    }),
  );

  it.effect(
    "broadcasts work-panel-state updates to subscribers on report and publishOpenFile",
    () =>
      Effect.gen(function* () {
        const tmp = makeTempDbPath();
        const threadId = ThreadId.make("thread-w1b-stream-1");
        try {
          yield* Effect.gen(function* () {
            yield* runMigrations();
            yield* seedThread(threadId);
            const service = yield* WorkPanelService.WorkPanelService;

            const collector = yield* service
              .subscribeState(threadId)
              .pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);
            yield* Effect.yieldNow;

            yield* service.reportState("conn-1", {
              threadId,
              windowId: "win-1",
              baseRevision: 0,
              seq: 1,
              patch: {
                panel: {
                  isOpen: true,
                  maximized: false,
                  activeSurfaceId: "file:Deck.pptx",
                  surfaces: [{ id: "file:Deck.pptx", kind: "file", relativePath: "Deck.pptx" }],
                },
                files: { "Deck.pptx": { slide: 4, slideCount: 10 } },
              },
            });

            yield* service.publishOpenFile({
              requestId: "req-1",
              threadId,
              relativePath: "Workbook.xlsx",
              sheet: "Q4",
            });

            const collected = yield* Fiber.join(collector);
            assert.equal(collected.length, 2);
            assert.equal(collected[0]?.revision, 1);
            assert.equal(collected[0]?.files["Deck.pptx"]?.slide, 4);
            assert.equal(collected[1]?.revision, 2);
            assert.equal(collected[1]?.files["Workbook.xlsx"]?.sheet, "Q4");
          }).pipe(Effect.provide(makeSqliteWorkPanelLayer(tmp.dbPath)));
        } finally {
          tmp.cleanup();
        }
      }),
  );

  it.effect(
    "bounds activeTurnConnectionByThreadId and evicts disconnected leases before live ones",
    () =>
      Effect.gen(function* () {
        const service = yield* WorkPanelService.WorkPanelService;
        const staleThread = ThreadId.make("thread-turn-stale-0");
        yield* service.recordTurnConnection(staleThread, "conn-stale-0");
        yield* service.disconnectConnection("conn-stale-0");
        // Still retained immediately after disconnect for in-flight turn lease isolation.
        assert.equal(yield* service.getTurnConnection(staleThread), "conn-stale-0");

        // Exceeding MAX_TRACKED_THREADS (512) evicts disconnected leases first while keeping live ones.
        const liveThread = ThreadId.make("thread-turn-live-first");
        yield* service.recordTurnConnection(liveThread, "conn-live");
        for (let i = 0; i < 520; i += 1) {
          yield* service.recordTurnConnection(
            ThreadId.make(`thread-turn-fill-${i}`),
            `conn-fill-${i}`,
          );
        }
        assert.isUndefined(yield* service.getTurnConnection(staleThread));
      }).pipe(Effect.provide(WorkPanelService.layer)),
  );
});
