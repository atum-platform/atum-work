// oxlint-disable effecttsgo/node-builtin-import -- Tests atomic starter rename, dual-path locks, in-flight settlement waiting, and pre-W2 trigger.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { describe, expect } from "vite-plus/test";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as WorkFileWriter from "./WorkFileWriter.ts";
import * as WorkPanelBroker from "./WorkPanelBroker.ts";
import * as WorkPanelService from "./WorkPanelService.ts";
import { saveWorkDeliverable } from "./workDeliverable.ts";
import { sha256Hex } from "./workFilePaths.ts";
import {
  getOrCreateWorkArtifactId,
  getWorkArtifactIdForPath,
  renameWorkStarterForTitle,
  resetWorkArtifactRegistryForTests,
  withWorkArtifactSettlementGate,
} from "./workStarterRename.ts";

const projectId = ProjectId.make("project-starter-rename-1");
const threadId = ThreadId.make("thread-starter-rename-1");
const runId = RunId.make("run-starter-rename-1");

function buildZip(parts: Readonly<Record<string, string>>): Buffer {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [entryPath, content] of Object.entries(parts)) {
    const name = Buffer.from(entryPath);
    const data = Buffer.from(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(NodeZlib.crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    local.copy(central, 6, 4, 28);
    central.writeUInt32LE(offset, 42);
    files.push(local, name, data);
    directory.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(parts).length, 8);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, central, end]);
}

const samplePptx = () =>
  buildZip({
    "[Content_Types].xml":
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
    "_rels/.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
    "ppt/presentation.xml":
      '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>',
    "ppt/slides/slide1.xml":
      '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Q4 Investor Pitch</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
  });

const makeLayer = () => {
  const sqlite = SqlitePersistence.layerMemory;
  const panel = WorkPanelService.layerSql.pipe(Layer.provide(sqlite));
  const broker = WorkPanelBroker.layerSql.pipe(Layer.provide(sqlite));
  const writer = WorkFileWriter.layerSql.pipe(Layer.provideMerge(broker), Layer.provide(sqlite));
  return Layer.mergeAll(sqlite, panel, broker, writer);
};

const seedThread = (workspaceRoot: string, title: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT OR IGNORE INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json
      ) VALUES (
        ${threadId}, ${projectId}, ${title}, 'codex', 'full-access', 'default', '2026-12-14T00:00:00.000Z', '2026-12-14T00:00:00.000Z', ${JSON.stringify({ worktreePath: workspaceRoot })}
      )
    `;
  });

describe("Atomic Starter Rename (W2b §4.3 item 1, §5.6)", () => {
  it.effect(
    "renames Deck.pptx to <Title>.pptx atomically: moves open tab, files entry, journal, history folder, write-log, and emits work-panel-renamed",
    () =>
      Effect.gen(function* () {
        resetWorkArtifactRegistryForTests();
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w2b-starter-rename-")),
        );
        try {
          const v0 = samplePptx();
          const v1 = Buffer.concat([v0, Buffer.from(" ")]);
          yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(workspace, "Deck.pptx"), v0));

          yield* Effect.gen(function* () {
            yield* seedThread(workspace, "Q4 Investor Pitch");
            const writer = yield* WorkFileWriter.WorkFileWriter;
            const panel = yield* WorkPanelService.WorkPanelService;
            const broker = yield* WorkPanelBroker.WorkPanelBroker;

            // Create a real history entry on Deck.pptx via WorkFileWriter.
            const writeRes = yield* writer.write({
              threadId,
              workspaceRoot: workspace,
              relativePath: "Deck.pptx",
              baseSha256: sha256Hex(v0),
              contents: v1,
              writer: "user",
              requestId: "save-before-rename-1",
            });
            expect(writeRes.status).toBe("committed");

            // Seed open tab, files entry, and userEdits journal on Deck.pptx.
            yield* panel.reportState("conn-1", {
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
                files: {
                  "Deck.pptx": { slide: 4, slideCount: 10, baseSha256: sha256Hex(v1) },
                },
                presence: { activeSurfaceId: "file:Deck.pptx", selection: "Slide 4" },
                userEdits: [
                  {
                    path: "Deck.pptx",
                    summary: { kind: "text", path: "Deck.pptx", diff: "Updated title" },
                  },
                ],
              },
            });

            // Connect an open editor in the broker on Deck.pptx.
            const brokerStream = yield* broker.connect("conn-1", {
              threadId,
              windowId: "win-1",
              openFiles: [{ relativePath: "Deck.pptx", editorInstanceId: "ed-deck-1" }],
            });
            const brokerFiber = yield* brokerStream.pipe(Stream.runDrain, Effect.forkChild);
            yield* Effect.yieldNow;

            // Subscribe to work-panel-renamed stream!
            const renamedFiber = yield* panel
              .subscribeRenamed(threadId)
              .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);
            yield* Effect.yieldNow;

            const result = yield* renameWorkStarterForTitle({
              threadId,
              workspaceRoot: workspace,
              sessionTitle: "Q4 Investor Pitch",
              workFileWriter: writer,
              workPanel: panel,
            });
            expect(result).toMatchObject({
              status: "renamed",
              from: "Deck.pptx",
              to: "Q4 Investor Pitch.pptx",
              historyMoved: true,
            });

            // Old Deck.pptx is gone; new Q4 Investor Pitch.pptx has identical bytes & baseSha256!
            const oldExists = yield* Effect.promise(() =>
              NodeFSP.lstat(NodePath.join(workspace, "Deck.pptx"))
                .then(() => true)
                .catch(() => false),
            );
            expect(oldExists).toBe(false);
            const newBytes = yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(workspace, "Q4 Investor Pitch.pptx")),
            );
            expect(sha256Hex(newBytes)).toBe(sha256Hex(v1));

            // History moved to Q4 Investor Pitch.pptx and old history is gone.
            const historyAfter = yield* writer.listHistory({
              threadId,
              workspaceRoot: workspace,
              relativePath: "Q4 Investor Pitch.pptx",
            });
            expect(historyAfter).toHaveLength(1);
            expect(historyAfter[0]?.resultSha256).toBe(sha256Hex(v1));
            expect(historyAfter[0]?.sha256).toBe(sha256Hex(v0));

            // View state moved tab, files entry, and journal entries in ONE revision.
            const stateAfter = yield* panel.getState(threadId);
            expect(stateAfter?.panel.activeSurfaceId).toBe("file:Q4 Investor Pitch.pptx");
            expect(stateAfter?.panel.surfaces).toEqual([
              expect.objectContaining({
                id: "file:Q4 Investor Pitch.pptx",
                relativePath: "Q4 Investor Pitch.pptx",
              }),
            ]);
            expect(stateAfter?.files["Deck.pptx"]).toBeUndefined();
            expect(stateAfter?.files["Q4 Investor Pitch.pptx"]).toMatchObject({
              slide: 4,
              slideCount: 10,
              baseSha256: sha256Hex(v1),
            });
            expect(stateAfter?.userEdits[0]?.path).toBe("Q4 Investor Pitch.pptx");

            // work-panel-renamed emitted with matching from, to, revision.
            const renamedEvents = Array.from(yield* Fiber.join(renamedFiber));
            expect(renamedEvents).toEqual([
              {
                threadId,
                from: "Deck.pptx",
                to: "Q4 Investor Pitch.pptx",
                revision: stateAfter?.revision,
              },
            ]);

            // Broker re-bound open editor to new path!
            expect(yield* broker.getConnectedEditorCount(threadId, "Deck.pptx")).toBe(0);
            expect(yield* broker.getConnectedEditorCount(threadId, "Q4 Investor Pitch.pptx")).toBe(
              1,
            );

            // Next autosave from the editor lands cleanly in Q4 Investor Pitch.pptx with unchanged baseSha256!
            const v2 = Buffer.concat([v1, Buffer.from("next")]);
            const nextSave = yield* writer.write({
              threadId,
              workspaceRoot: workspace,
              relativePath: "Q4 Investor Pitch.pptx",
              baseSha256: sha256Hex(v1),
              contents: v2,
              writer: "user",
              requestId: "save-after-rename-2",
            });
            expect(nextSave.status).toBe("committed");

            yield* broker.disconnectConnection("conn-1");
            yield* Fiber.interrupt(brokerFiber);
          }).pipe(Effect.provide(makeLayer()));
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );

  it.live(
    "waits for an in-flight settlement to finish and keeps the EXACT SAME artifactId for subsequent settlements on the new path",
    () =>
      Effect.gen(function* () {
        resetWorkArtifactRegistryForTests();
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w2b-starter-settle-")),
        );
        try {
          yield* Effect.promise(() =>
            NodeFSP.writeFile(NodePath.join(workspace, "Deck.pptx"), samplePptx()),
          );

          yield* Effect.gen(function* () {
            yield* seedThread(workspace, "Q4 Strategy");
            const writer = yield* WorkFileWriter.WorkFileWriter;
            const panel = yield* WorkPanelService.WorkPanelService;

            const originalArtifactId = getOrCreateWorkArtifactId(threadId, "Deck.pptx");
            const settlementEntered = yield* Deferred.make<void>();
            const releaseSettlement = yield* Deferred.make<void>();
            const order: string[] = [];

            // Hold settlement gate to simulate an in-flight settlement of Deck.pptx.
            const inflightSettlement = yield* withWorkArtifactSettlementGate(
              threadId,
              Effect.gen(function* () {
                order.push("settlement-start");
                yield* Deferred.succeed(settlementEntered, undefined);
                yield* Deferred.await(releaseSettlement);
                // While settlement is in flight, Deck.pptx MUST still exist at its original path!
                const stillAtOldPath = yield* Effect.promise(() =>
                  NodeFSP.lstat(NodePath.join(workspace, "Deck.pptx"))
                    .then(() => true)
                    .catch(() => false),
                );
                expect(stillAtOldPath).toBe(true);
                order.push("settlement-end");
              }),
            ).pipe(Effect.forkChild);

            yield* Deferred.await(settlementEntered);

            // Start rename while settlement is in flight: must wait!
            const renameFiber = yield* writer
              .renameStarter({
                threadId,
                workspaceRoot: workspace,
                fromRelativePath: "Deck.pptx",
                toRelativePath: "Q4 Strategy.pptx",
                workPanel: panel,
              })
              .pipe(
                Effect.tap(() => Effect.sync(() => order.push("rename-done"))),
                Effect.forkChild,
              );

            // Yield fibers so renameFiber enters the settlement gate wait without sleeping on real time.
            for (let i = 0; i < 8; i += 1) {
              yield* Effect.yieldNow;
            }
            expect(order).toEqual(["settlement-start"]);

            // Release in-flight settlement -> rename completes afterward!
            yield* Deferred.succeed(releaseSettlement, undefined);
            yield* Fiber.join(inflightSettlement);
            const renamed = yield* Fiber.join(renameFiber);
            expect(order).toEqual(["settlement-start", "settlement-end", "rename-done"]);
            expect(renamed).toMatchObject({
              status: "renamed",
              from: "Deck.pptx",
              to: "Q4 Strategy.pptx",
              artifactId: originalArtifactId,
            });

            // Artifact record now maps Q4 Strategy.pptx -> SAME artifactId!
            expect(getWorkArtifactIdForPath(threadId, "Deck.pptx")).toBeUndefined();
            expect(getWorkArtifactIdForPath(threadId, "Q4 Strategy.pptx")).toBe(originalArtifactId);

            // Subsequent settlement of Q4 Strategy.pptx reuses the EXACT SAME artifactId!
            const settled = yield* saveWorkDeliverable({
              threadId,
              runId,
              workspace,
              relativePath: "Q4 Strategy.pptx",
            });
            expect(settled.ok).toBe(true);
            if (settled.ok) {
              expect(settled.saved.artifactId).toBe(originalArtifactId);
            }
          }).pipe(Effect.provide(makeLayer()));
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );

  it.effect(
    "performs a strict no-op (no rename, no overwrite) when target <Title>.pptx already exists",
    () =>
      Effect.gen(function* () {
        resetWorkArtifactRegistryForTests();
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w2b-starter-collision-")),
        );
        try {
          const starterBytes = Buffer.from("starter deck bytes");
          const existingBytes = Buffer.from("existing human deck bytes");
          yield* Effect.promise(async () => {
            await NodeFSP.writeFile(NodePath.join(workspace, "Deck.pptx"), starterBytes);
            await NodeFSP.writeFile(
              NodePath.join(workspace, "Q4 Investor Pitch.pptx"),
              existingBytes,
            );
          });

          yield* Effect.gen(function* () {
            yield* seedThread(workspace, "Q4 Investor Pitch");
            const writer = yield* WorkFileWriter.WorkFileWriter;
            const panel = yield* WorkPanelService.WorkPanelService;

            const result = yield* renameWorkStarterForTitle({
              threadId,
              workspaceRoot: workspace,
              sessionTitle: "Q4 Investor Pitch",
              workFileWriter: writer,
              workPanel: panel,
            });
            expect(result).toEqual({
              status: "noop",
              reason: "target_exists",
              from: "Deck.pptx",
              to: "Q4 Investor Pitch.pptx",
            });

            // Both files are completely untouched!
            expect(
              yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(workspace, "Deck.pptx"))),
            ).toEqual(starterBytes);
            expect(
              yield* Effect.promise(() =>
                NodeFSP.readFile(NodePath.join(workspace, "Q4 Investor Pitch.pptx")),
              ),
            ).toEqual(existingBytes);
            // Preserve another file's history even when the destination itself was deleted.
            const targetHistory = NodePath.join(workspace, ".atum/history/Q4 Investor Pitch.pptx");
            yield* Effect.promise(async () => {
              await NodeFSP.unlink(NodePath.join(workspace, "Q4 Investor Pitch.pptx"));
              await NodeFSP.mkdir(targetHistory, { recursive: true });
            });
            const rename = () =>
              writer.renameStarter({
                threadId,
                workspaceRoot: workspace,
                fromRelativePath: "Deck.pptx",
                toRelativePath: "Q4 Investor Pitch.pptx",
                workPanel: panel,
              });
            expect(yield* rename()).toMatchObject({ status: "noop", reason: "target_exists" });
            // A rejected view-state commit must roll back both the file and history.
            const sql = yield* SqlClient.SqlClient;
            yield* sql`CREATE TRIGGER reject_rename BEFORE INSERT ON work_thread_view_state
              BEGIN SELECT RAISE(ABORT, 'simulated state write failure'); END`;
            yield* Effect.promise(async () => {
              await NodeFSP.rmdir(targetHistory);
              await NodeFSP.mkdir(NodePath.join(workspace, ".atum/history/Deck.pptx"));
            });
            expect((yield* Effect.flip(rename()))._tag).toBe("WorkFileIoError");
            expect(
              yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(workspace, "Deck.pptx"))),
            ).toEqual(starterBytes);
            expect(
              yield* Effect.promise(() =>
                NodeFSP.readdir(NodePath.join(workspace, ".atum/history")),
              ),
            ).toEqual(["Deck.pptx"]);
            expect(yield* panel.getState(threadId)).toBeUndefined();
          }).pipe(Effect.provide(makeLayer()));
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );

  it.effect(
    "pre-W2 titled session renames remaining starter file on first open and is idempotent on subsequent opens",
    () =>
      Effect.gen(function* () {
        resetWorkArtifactRegistryForTests();
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w2b-prew2-open-")),
        );
        try {
          yield* Effect.promise(() =>
            NodeFSP.writeFile(NodePath.join(workspace, "Workbook.xlsx"), Buffer.from("xlsx-bytes")),
          );

          yield* Effect.gen(function* () {
            yield* seedThread(workspace, "Annual Budget Forecast");
            const writer = yield* WorkFileWriter.WorkFileWriter;
            const panel = yield* WorkPanelService.WorkPanelService;

            // Even a rename that finishes before the live stream is pulled must carry the
            // path transition, which is absent from the persisted catch-up snapshot.
            const rename = renameWorkStarterForTitle({
              threadId,
              workspaceRoot: workspace,
              sessionTitle: "Annual Budget Forecast",
              workFileWriter: writer,
              workPanel: panel,
            });
            const [first] = yield* panel
              .subscribeState(threadId, 0, rename.pipe(Effect.orDie, Effect.asVoid))
              .pipe(Stream.take(1), Stream.runCollect);
            expect(first?.renamed).toMatchObject({
              from: "Workbook.xlsx",
              to: "Annual Budget Forecast.xlsx",
            });

            // Second open finds no remaining default starter -> returns null cleanly.
            const second = yield* renameWorkStarterForTitle({
              threadId,
              workspaceRoot: workspace,
              sessionTitle: "Annual Budget Forecast",
              workFileWriter: writer,
              workPanel: panel,
            });
            expect(second).toBeNull();
          }).pipe(Effect.provide(makeLayer()));
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );
});
