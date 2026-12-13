// @effect-diagnostics nodeBuiltinImport:off -- Exercises SQLite-backed broker holds, disconnects, and all 4 reconciliation tiers.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { layerFromPath } from "../persistence/Sqlite.ts";
import { makeWorkFileWriter } from "./WorkFileWriter.ts";
import { makeWorkPanelBroker, type WorkPanelBroker } from "./WorkPanelBroker.ts";
import { sha256Hex } from "./workFilePaths.ts";
import { verifyAndStampActivePanelConnectionId } from "./workRpcHelpers.ts";

const enc = (text: string) => Buffer.from(text, "utf8");

function makeFixture() {
  const rootDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-w2a-broker-"));
  const workspaceRoot = NodePath.join(rootDir, "workspace");
  const dbPath = NodePath.join(rootDir, "statev2.sqlite");
  NodeFS.mkdirSync(workspaceRoot, { recursive: true });
  return {
    workspaceRoot,
    dbPath,
    cleanup: () => NodeFS.rmSync(rootDir, { recursive: true, force: true }),
  };
}

const withDb = <A, E>(dbPath: string, effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  effect.pipe(Effect.provide(layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer))));

describe("WorkPanelBroker (§5.5 Window binding, queued/dispatched disconnects, and 4-tier reconciliation)", () => {
  it.effect("serializes competing dispatches and rejects a swapped editor before handoff", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("race");
      const queued = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const broker: WorkPanelBroker["Service"] = yield* makeWorkPanelBroker({
        hooks: {
          beforeLiveEditDispatch: (id) =>
            id === "swap"
              ? broker.updateOpenFiles("conn", threadId, [
                  { relativePath: "Memo.docx", editorInstanceId: "new" },
                ])
              : Deferred.succeed(queued, undefined).pipe(Effect.andThen(Deferred.await(resume))),
          afterLiveEditDispatched: () => broker.disconnectConnection("conn"),
        },
      });
      yield* Effect.asVoid(
        broker.connect("conn", {
          threadId,
          windowId: "win",
          openFiles: [{ relativePath: "Memo.docx", editorInstanceId: "old" }],
        }),
      );
      const otherThread = ThreadId.make("another-thread");
      yield* Effect.asVoid(
        broker.connect("conn", {
          threadId: otherThread,
          windowId: "win",
          openFiles: [{ relativePath: "Second.docx", editorInstanceId: "other" }],
        }),
      );
      assert.strictEqual(yield* broker.getConnectedEditorCount(threadId, "Memo.docx"), 1);
      const dispatch = (requestId: string) =>
        broker.dispatchLiveEdit({
          threadId,
          connectionId: "conn",
          relativePath: "Memo.docx",
          baseSha256: sha256Hex(enc("a")),
          expectedVersion: 1,
          operation: "edit",
          payload: {},
          requestId,
        });
      assert.strictEqual((yield* dispatch("swap")).status, "stale_target");
      const first = yield* dispatch("first").pipe(Effect.forkChild);
      yield* Deferred.await(queued);
      const second = yield* dispatch("second").pipe(Effect.result, Effect.forkChild);
      yield* Deferred.succeed(resume, undefined);
      assert.strictEqual((yield* Fiber.join(first)).status, "unknown_outcome");
      assert.strictEqual((yield* Fiber.join(second))._tag, "Failure");
      assert.strictEqual(yield* broker.getConnectedEditorCount(otherThread, "Second.docx"), 0);
      assert.deepStrictEqual(
        (yield* broker.listHeldPaths(threadId)).map((row) => row.requestId),
        ["first"],
      );
    }),
  );

  it.effect(
    "binds live edits strictly to initiating connectionId; disconnect while queued deletes row and allows file fallback",
    () =>
      Effect.gen(function* () {
        const fx = makeFixture();
        const threadId = ThreadId.make("thread-broker-queued");
        try {
          const baseBytes = enc("base-v0");
          const baseSha = sha256Hex(baseBytes);
          NodeFS.writeFileSync(NodePath.join(fx.workspaceRoot, "Memo.docx"), baseBytes);

          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const windowBReceived: string[] = [];

              const broker: WorkPanelBroker["Service"] = yield* makeWorkPanelBroker({
                sql,
                hooks: {
                  // Disconnect window A while the request is still in `queued` state (before dispatch).
                  beforeLiveEditDispatch: () => broker.disconnectConnection("conn-A"),
                },
              });

              yield* Effect.asVoid(
                broker.connect("conn-A", {
                  threadId,
                  windowId: "win-A",
                  openFiles: [{ relativePath: "Memo.docx", editorInstanceId: "ed-A" }],
                }),
              );
              const streamB = yield* broker.connect("conn-B", {
                threadId,
                windowId: "win-B",
                openFiles: [{ relativePath: "Memo.docx", editorInstanceId: "ed-B" }],
              });
              const fiberB = yield* streamB.pipe(
                Stream.runForEach((ev) =>
                  Effect.sync(() => {
                    if (ev.kind === "live_edit") windowBReceived.push(ev.requestId);
                  }),
                ),
                Effect.forkChild,
              );

              const res = yield* broker.dispatchLiveEdit({
                threadId,
                connectionId: "conn-A",
                relativePath: "Memo.docx",
                baseSha256: baseSha,
                expectedVersion: 1,
                operation: "insertParagraph",
                payload: { text: "hello" },
                requestId: "live-queued-1",
              });

              // Never rerouted to window B; row deleted; safe fallback to file tier under C4!
              assert.deepStrictEqual(res, {
                status: "fallback_to_file",
                requestId: "live-queued-1",
                reason: "disconnected_while_queued",
              });
              assert.deepStrictEqual(windowBReceived, []);
              assert.deepStrictEqual(yield* broker.listHeldPaths(threadId), []);
              const rows =
                yield* sql`SELECT * FROM work_file_write_log WHERE request_id = 'live-queued-1'`;
              assert.strictEqual(rows.length, 0);

              yield* Fiber.interrupt(fiberB);
            }),
          );
        } finally {
          fx.cleanup();
        }
      }),
  );

  it.effect(
    "Reconciliation Proof 1 (durable write-log): editor autosaved listing requestId in live_request_ids -> applied & hold lifts",
    () =>
      Effect.gen(function* () {
        const fx = makeFixture();
        const threadId = ThreadId.make("thread-reconcile-1");
        try {
          const h0Bytes = enc("H0");
          const h1Bytes = enc("H1-with-live-edit");
          const h0 = sha256Hex(h0Bytes);
          const h1 = sha256Hex(h1Bytes);
          NodeFS.writeFileSync(NodePath.join(fx.workspaceRoot, "Memo.docx"), h0Bytes);

          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const broker: WorkPanelBroker["Service"] = yield* makeWorkPanelBroker({
                sql,
                hooks: {
                  afterLiveEditDispatched: () => broker.disconnectConnection("conn-1"),
                },
              });
              const writer = yield* makeWorkFileWriter({
                sql,
                broker,
                knownWorkspaceRoots: [fx.workspaceRoot],
              });

              yield* Effect.asVoid(
                broker.connect("conn-1", {
                  threadId,
                  windowId: "win-1",
                  openFiles: [{ relativePath: "Memo.docx", editorInstanceId: "ed-1" }],
                }),
              );

              const dispatched = yield* broker.dispatchLiveEdit({
                threadId,
                connectionId: "conn-1",
                relativePath: "Memo.docx",
                baseSha256: h0,
                expectedVersion: 1,
                operation: "insertParagraph",
                payload: { text: "New paragraph" },
                requestId: "live-p1",
              });
              assert.strictEqual(dispatched.status, "unknown_outcome");

              yield* writer.write({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Other.docx",
                baseSha256: null,
                contents: h1Bytes,
                writer: "user",
                requestId: "different-path",
                liveRequestIds: ["live-p1"],
              });
              assert.strictEqual(
                (yield* broker.reconcilePath({
                  threadId,
                  workspaceRoot: fx.workspaceRoot,
                  relativePath: "Memo.docx",
                })).status,
                "not_on_disk",
              );
              // Editor had applied live-p1 and autosaved with liveRequestIds: ["live-p1"] (user write is never blocked!).
              const autosave = yield* writer.write({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Memo.docx",
                baseSha256: h0,
                contents: h1Bytes,
                writer: "user",
                requestId: "save-with-live-p1",
                liveRequestIds: ["live-p1"],
              });
              assert.strictEqual(autosave.status, "committed");

              // Reconcile resolves via Tier 1 (durable write-log) and lifts the hold!
              const reconciled = yield* broker.reconcilePath({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Memo.docx",
              });
              assert.deepStrictEqual(reconciled, {
                status: "applied",
                proof: "write_log",
                requestId: "live-p1",
                savedSha256: h1,
              });
              assert.deepStrictEqual(yield* broker.listHeldPaths(threadId), []);
            }),
          );
        } finally {
          fx.cleanup();
        }
      }),
  );

  it.effect(
    "Reconciliation Proof 2 (same buffer reconnects): queries 64-entry dedup memory -> applied or not_applied; evicted falls through to Tier 3",
    () =>
      Effect.gen(function* () {
        const fx = makeFixture();
        const threadId = ThreadId.make("thread-reconcile-2");
        try {
          const h0Bytes = enc("H0-dedup");
          const h0 = sha256Hex(h0Bytes);
          NodeFS.writeFileSync(NodePath.join(fx.workspaceRoot, "Memo.docx"), h0Bytes);

          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              let disconnectOnDispatch = true;
              const broker: WorkPanelBroker["Service"] = yield* makeWorkPanelBroker({
                sql,
                hooks: {
                  afterLiveEditDispatched: () =>
                    disconnectOnDispatch ? broker.disconnectConnection("conn-orig") : Effect.void,
                },
              });

              // Case 2a: applied in returning same buffer (same windowId + editorInstanceId)
              yield* Effect.asVoid(
                broker.connect("conn-orig", {
                  threadId,
                  windowId: "win-same",
                  openFiles: [{ relativePath: "Memo.docx", editorInstanceId: "ed-instance-1" }],
                }),
              );
              const d1 = yield* broker.dispatchLiveEdit({
                threadId,
                connectionId: "conn-orig",
                relativePath: "Memo.docx",
                baseSha256: h0,
                expectedVersion: 1,
                operation: "insertParagraph",
                payload: { text: "p1" },
                requestId: "live-p2-applied",
              });
              assert.strictEqual(d1.status, "unknown_outcome");

              // Same windowId + same editorInstanceId reconnects on a new socket connectionId!
              const reconnectStream = yield* broker.connect("conn-reconnected", {
                threadId,
                windowId: "win-same",
                openFiles: [{ relativePath: "Memo.docx", editorInstanceId: "ed-instance-1" }],
              });
              const responder = yield* reconnectStream.pipe(
                Stream.runForEach((ev) => {
                  if (ev.kind !== "dedup_query") return Effect.void;
                  if (ev.queryRequestId === "live-p2-applied") {
                    return broker
                      .respond("conn-reconnected", {
                        kind: "dedup_query",
                        requestId: ev.requestId,
                        found: true,
                        outcome: "applied",
                        editorVersion: 2,
                      })
                      .pipe(Effect.ignore);
                  }
                  if (ev.queryRequestId === "live-p2-not-applied") {
                    return broker
                      .respond("conn-reconnected", {
                        kind: "dedup_query",
                        requestId: ev.requestId,
                        found: true,
                        outcome: "not_applied",
                      })
                      .pipe(Effect.ignore);
                  }
                  // Evicted from 64-entry dedup table -> found: false (no proof!)
                  return broker
                    .respond("conn-reconnected", {
                      kind: "dedup_query",
                      requestId: ev.requestId,
                      found: false,
                    })
                    .pipe(Effect.ignore);
                }),
                Effect.forkChild,
              );

              const rApplied = yield* broker.reconcilePath({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Memo.docx",
              });
              assert.deepStrictEqual(rApplied, {
                status: "applied",
                proof: "editor_dedup",
                requestId: "live-p2-applied",
                version: 2,
              });
              assert.deepStrictEqual(yield* broker.listHeldPaths(threadId), []);

              // Case 2b: not_applied in returning same buffer -> hold lifts!
              yield* Effect.asVoid(
                broker.connect("conn-orig", {
                  threadId,
                  windowId: "win-same",
                  openFiles: [{ relativePath: "Memo.docx", editorInstanceId: "ed-instance-1" }],
                }),
              );
              yield* broker.dispatchLiveEdit({
                threadId,
                connectionId: "conn-orig",
                relativePath: "Memo.docx",
                baseSha256: h0,
                expectedVersion: 2,
                operation: "insertParagraph",
                payload: { text: "p2" },
                requestId: "live-p2-not-applied",
              });
              const rNotApplied = yield* broker.reconcilePath({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Memo.docx",
              });
              assert.deepStrictEqual(rNotApplied, {
                status: "not_applied",
                proof: "editor_dedup",
                requestId: "live-p2-not-applied",
              });
              assert.deepStrictEqual(yield* broker.listHeldPaths(threadId), []);

              // Case 2c: evicted from 64-entry dedup memory -> falls through to Tier 3 (`not_on_disk`), hold STAYS!
              yield* Effect.asVoid(
                broker.connect("conn-orig", {
                  threadId,
                  windowId: "win-same",
                  openFiles: [{ relativePath: "Memo.docx", editorInstanceId: "ed-instance-1" }],
                }),
              );
              yield* broker.dispatchLiveEdit({
                threadId,
                connectionId: "conn-orig",
                relativePath: "Memo.docx",
                baseSha256: h0,
                expectedVersion: 2,
                operation: "insertParagraph",
                payload: { text: "p3" },
                requestId: "live-p2-evicted",
              });
              const rEvicted = yield* broker.reconcilePath({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Memo.docx",
              });
              assert.deepStrictEqual(rEvicted, {
                status: "not_on_disk",
                proof: "file_hash",
                requestId: "live-p2-evicted",
                baseSha256: h0,
                currentSha256: h0,
              });
              assert.strictEqual((yield* broker.listHeldPaths(threadId)).length, 1);

              disconnectOnDispatch = false;
              yield* Fiber.interrupt(responder);
            }),
          );
        } finally {
          fx.cleanup();
        }
      }),
  );

  it.effect(
    "Reconciliation Proofs 3 & 4 (not_on_disk & file_changed_unlisted) + server restart while dispatched + reconciles lift",
    () =>
      Effect.gen(function* () {
        const fx = makeFixture();
        const threadId = ThreadId.make("thread-reconcile-34");
        try {
          const h0Bytes = enc("H0-base");
          const h1Bytes = enc("H1-unlisted-save");
          const h2Bytes = enc("H2-reconciled-assistant");
          const h0 = sha256Hex(h0Bytes);
          const h1 = sha256Hex(h1Bytes);
          const h2 = sha256Hex(h2Bytes);
          const filePath = NodePath.join(fx.workspaceRoot, "Memo.docx");
          NodeFS.writeFileSync(filePath, h0Bytes);

          // Session 1: Insert a `dispatched` live row simulating server crash mid-dispatch!
          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql`
                INSERT INTO work_file_write_log (
                  thread_id, request_id, kind, path, base_sha256, result_sha256,
                  temp_file_name, expected_version, writer, state, live_request_ids,
                  window_id, editor_instance_id, at
                ) VALUES (
                  ${threadId}, 'live-restart-hold', 'live', 'Memo.docx', ${h0}, NULL,
                  NULL, 1, 'assistant', 'dispatched', NULL,
                  'win-gone', 'ed-gone', '2026-12-13T12:00:00.000Z'
                )
              `;
            }),
          );

          // Session 2 (after server restart): recovery transitions `dispatched` -> `unknown_outcome`, hold persists!
          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const broker = yield* makeWorkPanelBroker({ sql });
              const writer = yield* makeWorkFileWriter({
                sql,
                broker,
                knownWorkspaceRoots: [fx.workspaceRoot],
              });

              const holds = yield* broker.listHeldPaths(threadId);
              assert.strictEqual(holds.length, 1);
              assert.strictEqual(holds[0]?.requestId, "live-restart-hold");
              assert.strictEqual(holds[0]?.state, "unknown_outcome");

              // Proof 3: Window gone, disk still equals H0 -> `not_on_disk`, hold STAYS!
              const tier3 = yield* broker.reconcilePath({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Memo.docx",
              });
              assert.deepStrictEqual(tier3, {
                status: "not_on_disk",
                proof: "file_hash",
                requestId: "live-restart-hold",
                baseSha256: h0,
                currentSha256: h0,
              });
              assert.strictEqual((yield* broker.listHeldPaths(threadId)).length, 1);

              // Assistant mutation without `reconciles` is refused by BOTH broker and WorkFileWriter!
              const brokerBlocked = yield* Effect.result(
                broker.dispatchLiveEdit({
                  threadId,
                  connectionId: "conn-any",
                  relativePath: "Memo.docx",
                  baseSha256: h0,
                  expectedVersion: 1,
                  operation: "insert",
                  payload: {},
                }),
              );
              assert.strictEqual(brokerBlocked._tag, "Failure");
              if (brokerBlocked._tag === "Failure") {
                assert.strictEqual(
                  brokerBlocked.failure._tag,
                  "WorkPanelBrokerReconcileRequiredError",
                );
              }

              // Proof 4: File changes on disk WITHOUT listing `live-restart-hold` -> `unknown_outcome`, hold STAYS!
              yield* writer.write({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Memo.docx",
                baseSha256: h0,
                contents: h1Bytes,
                writer: "user",
                requestId: "user-unlisted-save",
              });

              const tier4 = yield* broker.reconcilePath({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Memo.docx",
              });
              assert.deepStrictEqual(tier4, {
                status: "unknown_outcome",
                proof: "file_changed_unlisted",
                requestId: "live-restart-hold",
                baseSha256: h0,
                currentSha256: h1,
              });
              assert.strictEqual((yield* broker.listHeldPaths(threadId)).length, 1);

              // Now agent re-reads H1 and sends mutation with `reconciles: 'live-restart-hold'` + current hash H1 -> succeeds & lifts hold!
              const reconciledWrite = yield* writer.write({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Memo.docx",
                baseSha256: h1,
                contents: h2Bytes,
                writer: "assistant",
                requestId: "assistant-reconcile-write",
                reconciles: "live-restart-hold",
              });
              assert.strictEqual(reconciledWrite.status, "committed");
              assert.strictEqual(reconciledWrite.resultSha256, h2);
              assert.deepStrictEqual(yield* broker.listHeldPaths(threadId), []);
            }),
          );
        } finally {
          fx.cleanup();
        }
      }),
  );

  it("verifies ActivePanelContext.connectionId against sending socket and stamps when absent", () => {
    const base = {
      isOpen: true,
      activeSurfaceId: "file:Memo.docx",
      openFilePaths: ["Memo.docx"],
      windowId: "win-1",
      panelRevision: 3,
      selection: "p1: Hello",
    };

    // Omitted connectionId -> stamped with socket's connectionId.
    const stamped = verifyAndStampActivePanelConnectionId(base, "sock-123");
    assert.isTrue(stamped.ok);
    if (stamped.ok) {
      assert.strictEqual(stamped.panel?.connectionId, "sock-123");
    }

    // Matching connectionId -> accepted.
    const matched = verifyAndStampActivePanelConnectionId(
      { ...base, connectionId: "sock-123" },
      "sock-123",
    );
    assert.isTrue(matched.ok);

    // Mismatched/spoofed connectionId -> rejected!
    const mismatched = verifyAndStampActivePanelConnectionId(
      { ...base, connectionId: "sock-other" },
      "sock-123",
    );
    assert.isFalse(mismatched.ok);
  });
});
