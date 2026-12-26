// oxlint-disable effecttsgo/node-builtin-import -- Exercises real disk atomic rename, fsync, CoW clones, symlinks, and SQLite recovery.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { layerFromPath } from "../persistence/Sqlite.ts";
import {
  makeWorkFileWriter,
  WORK_HISTORY_RING_BUFFER_MAX,
  WORK_TURN_START_SNAPSHOT_MAX_FILES,
  WorkFileFaultError,
  type WorkFileWriterFaultHooks,
} from "./WorkFileWriter.ts";
import { makeWorkPanelBroker, type WorkPanelBroker } from "./WorkPanelBroker.ts";
import {
  computeCanonicalLockKeys,
  isWorkTempFileName,
  sha256Hex,
  withFullSyncTransaction,
} from "./workFilePaths.ts";
import { filterHiddenWorkHistoryEntries, isHiddenWorkHistoryPath } from "./workRpcHelpers.ts";

const enc = (text: string) => Buffer.from(text, "utf8");

function makeWorkspaceFixture() {
  const rootDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-w2a-writer-"));
  const workspaceRoot = NodePath.join(rootDir, "workspace");
  const dbPath = NodePath.join(rootDir, "statev2.sqlite");
  NodeFS.mkdirSync(workspaceRoot, { recursive: true });
  return {
    rootDir,
    workspaceRoot,
    dbPath,
    cleanup: () => NodeFS.rmSync(rootDir, { recursive: true, force: true }),
  };
}

const seedThreadRow = (threadId: ThreadId, workspaceRoot: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-12-13T12:00:00.000Z";
    yield* sql`
      INSERT OR REPLACE INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode,
        interaction_mode, active_provider_thread_id, created_at, updated_at,
        archived_at, deleted_at, payload_json
      ) VALUES (
        ${threadId}, 'proj-w2a', 'Work Session', 'codex', 'full-access',
        'default', NULL, ${now}, ${now},
        NULL, NULL, ${JSON.stringify({ worktreePath: workspaceRoot })}
      )
    `;
  });

const withDb = <A, E>(dbPath: string, effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  effect.pipe(Effect.provide(layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer))));

describe("WorkFileWriter (§5.4 Write & Recovery Contract C1-C7)", () => {
  it.effect(
    "does not overwrite a racing file or symlink and cleans up failed attempts before retry",
    () =>
      Effect.gen(function* () {
        const fx = makeWorkspaceFixture();
        const threadId = ThreadId.make("racing-create");
        const target = NodePath.join(fx.workspaceRoot, "new.docx");
        try {
          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* seedThreadRow(threadId, fx.workspaceRoot);
              const levels = yield* withFullSyncTransaction(
                sql,
                sql<{ synchronous: number }>`PRAGMA synchronous`,
              );
              // WAL-mode transactions keep connection-level PRAGMA synchronous = NORMAL (1)
              // instead of toggling FULL (2) on the shared SQLite pool.
              assert.strictEqual(levels[0]?.synchronous, 1);
              let race: "file" | "symlink" | "none" = "file";
              const writer = yield* makeWorkFileWriter({
                sql,
                hooks: {
                  afterHistoryBeforeRename: () =>
                    Effect.sync(() => {
                      if (race === "file") NodeFS.writeFileSync(target, "other");
                      if (race === "symlink") NodeFS.symlinkSync("missing.docx", target);
                    }),
                },
              });
              const input = {
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "new.docx",
                baseSha256: null,
                contents: enc("my bytes"),
                writer: "user" as const,
                requestId: "create",
              };
              for (const kind of ["file", "symlink"] as const) {
                race = kind;
                const result = yield* Effect.result(writer.write(input));
                assert.strictEqual(result._tag, "Failure");
                if (kind === "file")
                  assert.strictEqual(NodeFS.readFileSync(target, "utf8"), "other");
                else assert.strictEqual(NodeFS.readlinkSync(target), "missing.docx");
                assert.deepStrictEqual(
                  NodeFS.readdirSync(fx.workspaceRoot).filter(isWorkTempFileName),
                  [],
                );
                assert.lengthOf(yield* sql`SELECT * FROM work_file_write_log`, 0);
                assert.lengthOf(yield* sql`SELECT * FROM work_file_write_temps`, 0);
                NodeFS.unlinkSync(target);
              }
              race = "none";
              yield* writer.write(input);
              const alias = NodePath.join(fx.workspaceRoot, "hard.docx");
              NodeFS.linkSync(target, alias);
              const keys = yield* Effect.promise(() =>
                Promise.all([computeCanonicalLockKeys(target), computeCanonicalLockKeys(alias)]),
              );
              assert.match(keys[0]![0]!, /^ino:/);
              assert.strictEqual(keys[0]![0], keys[1]![0]);
              NodeFS.unlinkSync(alias);
              NodeFS.symlinkSync(fx.rootDir, NodePath.join(fx.workspaceRoot, ".atum"));
              const update = {
                ...input,
                baseSha256: sha256Hex(input.contents),
                requestId: "update",
                contents: enc("updated"),
              };
              assert.strictEqual((yield* Effect.result(writer.write(update)))._tag, "Failure");
              assert.strictEqual(NodeFS.existsSync(NodePath.join(fx.rootDir, "history")), false);
              NodeFS.unlinkSync(NodePath.join(fx.workspaceRoot, ".atum"));
              assert.strictEqual((yield* writer.write(update)).status, "committed");
            }),
          );
        } finally {
          fx.cleanup();
        }
      }),
  );

  it.effect(
    "recovers exact staged paths and legacy creates without sweeping unrelated workspace files",
    () =>
      Effect.gen(function* () {
        const fx = makeWorkspaceFixture();
        const threadId = ThreadId.make("orphan-create");
        const input = {
          threadId,
          workspaceRoot: fx.workspaceRoot,
          relativePath: "dir/new.docx",
          baseSha256: null,
          contents: enc("new"),
          writer: "user" as const,
          requestId: "new",
        };
        try {
          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* seedThreadRow(threadId, fx.workspaceRoot);
              const writer = yield* makeWorkFileWriter({
                sql,
                hooks: {
                  afterPreparedBeforeTempWrite: () =>
                    Effect.fail(new WorkFileFaultError({ message: "crash" })),
                },
              });
              yield* Effect.exit(writer.write(input));
              assert.lengthOf(NodeFS.readdirSync(NodePath.join(fx.workspaceRoot, "dir")), 1);
            }),
          );
          const unrelated = NodePath.join(fx.workspaceRoot, ".atum-tmp-unrelated.tmp");
          NodeFS.writeFileSync(unrelated, "not owned by this writer");
          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* makeWorkFileWriter({ sql });
              assert.strictEqual(
                NodeFS.readFileSync(unrelated, "utf8"),
                "not owned by this writer",
              );
              assert.lengthOf(NodeFS.readdirSync(NodePath.join(fx.workspaceRoot, "dir")), 0);

              const realRoot = NodeFS.realpathSync(fx.workspaceRoot);
              const dirPath = NodePath.join(realRoot, "dir");
              const tempName = ".atum-tmp-legacy-create.tmp";
              const tempPath = NodePath.join(dirPath, tempName);
              const targetPath = NodePath.join(realRoot, input.relativePath);
              NodeFS.writeFileSync(tempPath, input.contents);
              NodeFS.linkSync(tempPath, targetPath);
              const sha = sha256Hex(input.contents);
              yield* sql`
                INSERT INTO work_file_write_temps (thread_id, request_id, workspace_root, temp_path, reconciles)
                VALUES (${threadId}, ${input.requestId}, ${realRoot}, ${tempPath}, NULL)
              `;
              yield* sql`
                INSERT INTO work_file_write_log (
                  thread_id, request_id, kind, path, base_sha256, result_sha256,
                  temp_file_name, expected_version, writer, state, live_request_ids,
                  window_id, editor_instance_id, at
                ) VALUES (
                  ${threadId}, ${input.requestId}, 'write', ${input.relativePath},
                  NULL, ${sha}, ${tempName}, NULL, 'user', 'prepared', NULL,
                  NULL, NULL, '2026-12-13T12:00:00.000Z'
                )
              `;
            }),
          );
          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const writer = yield* makeWorkFileWriter({ sql });
              assert.strictEqual((yield* writer.write(input)).status, "already_committed");
              assert.strictEqual(
                NodeFS.statSync(NodePath.join(fx.workspaceRoot, input.relativePath)).nlink,
                1,
              );
              assert.lengthOf(yield* sql`SELECT * FROM work_file_write_temps`, 0);
            }),
          );
        } finally {
          fx.cleanup();
        }
      }),
  );

  it.effect(
    "C1: rejects missing/invalid baseSha256 before reading and enforces exclusive create",
    () =>
      Effect.gen(function* () {
        const fx = makeWorkspaceFixture();
        const threadId = ThreadId.make("thread-c1");
        try {
          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* seedThreadRow(threadId, fx.workspaceRoot);
              const writer = yield* makeWorkFileWriter({
                sql,
                knownWorkspaceRoots: [fx.workspaceRoot],
              });

              // Missing baseSha256 is rejected immediately.
              const missingExit = yield* Effect.exit(
                writer.write({
                  threadId,
                  workspaceRoot: fx.workspaceRoot,
                  relativePath: "Memo.docx",
                  baseSha256: undefined as unknown as string,
                  contents: enc("hello"),
                  writer: "user",
                  requestId: "req-missing-base",
                }),
              );
              assert.isTrue(Exit.isFailure(missingExit));
              if (Exit.isFailure(missingExit)) {
                const err = missingExit.cause.reasons[0];
                assert.strictEqual(
                  err?._tag === "Fail" ? err.error._tag : undefined,
                  "WorkFileMissingBaseError",
                );
              }

              // Exclusive create (`baseSha256: null`) succeeds on non-existent file.
              const created = yield* writer.write({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Memo.docx",
                baseSha256: null,
                contents: enc("v0"),
                writer: "user",
                requestId: "req-create-1",
              });
              assert.strictEqual(created.status, "committed");
              assert.strictEqual(created.resultSha256, sha256Hex(enc("v0")));

              // Exclusive create against existing file is rejected (`WorkFileAlreadyExistsError`).
              const existsExit = yield* Effect.exit(
                writer.write({
                  threadId,
                  workspaceRoot: fx.workspaceRoot,
                  relativePath: "Memo.docx",
                  baseSha256: null,
                  contents: enc("overwrite"),
                  writer: "user",
                  requestId: "req-create-2",
                }),
              );
              assert.isTrue(Exit.isFailure(existsExit));
              if (Exit.isFailure(existsExit)) {
                const err = existsExit.cause.reasons[0];
                assert.strictEqual(
                  err?._tag === "Fail" ? err.error._tag : undefined,
                  "WorkFileAlreadyExistsError",
                );
              }
              assert.strictEqual(
                NodeFS.readFileSync(NodePath.join(fx.workspaceRoot, "Memo.docx"), "utf8"),
                "v0",
              );
            }),
          );
        } finally {
          fx.cleanup();
        }
      }),
  );

  it.effect(
    "C2: concurrent writers via symlink and different letter case serialize on the same canonical lock",
    () =>
      Effect.gen(function* () {
        const fx = makeWorkspaceFixture();
        const threadId = ThreadId.make("thread-c2");
        try {
          const initial = enc("base-bytes");
          const baseSha = sha256Hex(initial);
          const realFile = NodePath.join(fx.workspaceRoot, "Memo.docx");
          NodeFS.writeFileSync(realFile, initial);
          NodeFS.symlinkSync(realFile, NodePath.join(fx.workspaceRoot, "alias-memo.docx"));

          // On case-insensitive macOS APFS, `memo.docx` aliases `Memo.docx`.
          // On case-sensitive Linux, test symlink + hardlink alias too.
          const caseAliased = NodeFS.existsSync(NodePath.join(fx.workspaceRoot, "memo.docx"));
          const secondPath = caseAliased ? "memo.docx" : "hardlink-memo.docx";
          if (!caseAliased) {
            NodeFS.linkSync(realFile, NodePath.join(fx.workspaceRoot, secondPath));
          }

          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* seedThreadRow(threadId, fx.workspaceRoot);
              const writer = yield* makeWorkFileWriter({
                sql,
                knownWorkspaceRoots: [fx.workspaceRoot],
              });

              const [r1, r2] = yield* Effect.all(
                [
                  Effect.result(
                    writer.write({
                      threadId,
                      workspaceRoot: fx.workspaceRoot,
                      relativePath: "alias-memo.docx",
                      baseSha256: baseSha,
                      contents: enc("from-symlink"),
                      writer: "user",
                      requestId: "req-conc-symlink",
                    }),
                  ),
                  Effect.result(
                    writer.write({
                      threadId,
                      workspaceRoot: fx.workspaceRoot,
                      relativePath: secondPath,
                      baseSha256: baseSha,
                      contents: enc("from-case-or-hardlink"),
                      writer: "user",
                      requestId: "req-conc-case",
                    }),
                  ),
                ],
                { concurrency: "unbounded" },
              );

              const successes = [r1, r2].filter((r) => r._tag === "Success");
              const failures = [r1, r2].filter((r) => r._tag === "Failure");
              assert.strictEqual(successes.length, 1);
              assert.strictEqual(failures.length, 1);
              if (failures[0]?._tag === "Failure") {
                assert.strictEqual(failures[0].failure._tag, "WorkFileStaleBaseError");
              }
            }),
          );
        } finally {
          fx.cleanup();
        }
      }),
  );

  it.effect(
    "C3: preserves predecessor via CoW clone (nlink=1, never hard link), enforces 20-entry ring buffer, and hides .atum/history",
    () =>
      Effect.gen(function* () {
        const fx = makeWorkspaceFixture();
        const threadId = ThreadId.make("thread-c3-ring");
        try {
          let clockMs = Date.parse("2026-12-13T10:00:00.000Z");
          const filePath = NodePath.join(fx.workspaceRoot, "Report.docx");
          let currentBytes = enc("rev-0");
          NodeFS.writeFileSync(filePath, currentBytes);

          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* seedThreadRow(threadId, fx.workspaceRoot);
              const writer = yield* makeWorkFileWriter({
                sql,
                knownWorkspaceRoots: [fx.workspaceRoot],
                nowMs: () => (clockMs += 1000),
              });

              for (let i = 1; i <= 25; i += 1) {
                const next = enc(`rev-${i}`);
                const res = yield* writer.write({
                  threadId,
                  workspaceRoot: fx.workspaceRoot,
                  relativePath: "Report.docx",
                  baseSha256: sha256Hex(currentBytes),
                  contents: next,
                  writer: "user",
                  requestId: `req-ring-${i}`,
                });
                assert.strictEqual(res.status, "committed");
                // Live file must ALWAYS have nlink === 1 (never hard-linked).
                const stat = NodeFS.lstatSync(filePath);
                assert.strictEqual(stat.nlink, 1);
                currentBytes = next;
              }

              const history = yield* writer.listHistory({
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Report.docx",
              });
              assert.strictEqual(history.length, WORK_HISTORY_RING_BUFFER_MAX);
              // Newest history entry holds rev-24 (the predecessor of rev-25).
              assert.strictEqual(history[0]?.sha256, sha256Hex(enc("rev-24")));
              // Oldest kept entry holds rev-5 (25 - 20 = 5).
              assert.strictEqual(history.at(-1)?.sha256, sha256Hex(enc("rev-5")));

              const restoreInput = {
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Report.docx",
                entryId: history.at(-1)!.entryId,
                baseSha256: sha256Hex(currentBytes),
                requestId: "restore-oldest",
              };
              yield* writer.restoreHistory(restoreInput);
              const replay = yield* writer.restoreHistory(restoreInput);
              assert.strictEqual(replay.status, "already_committed");
              assert.strictEqual(replay.resultSha256, sha256Hex(enc("rev-5")));

              // Files panel filtering hides both `.atum/history` and `.atum` (when only containing `history`).
              assert.isTrue(isHiddenWorkHistoryPath(".atum/history"));
              assert.isTrue(isHiddenWorkHistoryPath(".atum/history/Report.docx/foo.docx"));
              assert.isFalse(isHiddenWorkHistoryPath("Report.docx"));
              const filtered = yield* Effect.promise(() =>
                filterHiddenWorkHistoryEntries(fx.workspaceRoot, [
                  { path: ".atum", kind: "directory" },
                  { path: ".atum/history", kind: "directory" },
                  { path: "Report.docx", kind: "file" },
                ]),
              );
              assert.deepStrictEqual(filtered, [{ path: "Report.docx", kind: "file" }]);
            }),
          );
        } finally {
          fx.cleanup();
        }
      }),
  );

  it.effect(
    "reserves the request across different directories before either file is published",
    () =>
      Effect.gen(function* () {
        const fx = makeWorkspaceFixture();
        try {
          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const input = {
                threadId: ThreadId.make("request-race"),
                workspaceRoot: fx.workspaceRoot,
                baseSha256: null,
                contents: enc("one save"),
                writer: "user" as const,
                requestId: "same-request",
              };
              const competing = yield* makeWorkFileWriter({ sql });
              const writer = yield* makeWorkFileWriter({
                sql,
                hooks: {
                  afterHistoryBeforeRename: () =>
                    Effect.gen(function* () {
                      const other = yield* Effect.result(
                        competing.write({ ...input, relativePath: "b/file.docx" }),
                      );
                      assert.strictEqual(other._tag, "Failure");
                    }),
                },
              });
              assert.strictEqual(
                (yield* writer.write({ ...input, relativePath: "a/file.docx" })).status,
                "committed",
              );
              assert.isFalse(NodeFS.existsSync(NodePath.join(fx.workspaceRoot, "b/file.docx")));
              assert.lengthOf(yield* sql`SELECT * FROM work_file_write_temps`, 0);
            }),
          );
        } finally {
          fx.cleanup();
        }
      }),
  );

  it.effect(
    "C3/C6 Interrupted writes: all 4 crash points + legacy prepared-row recovery ordering",
    () =>
      Effect.gen(function* () {
        const crashPoints: ReadonlyArray<{
          readonly label: string;
          readonly hookKey: keyof WorkFileWriterFaultHooks;
          readonly outcomeAfterRecovery: "rollback_and_replay_commits" | "committed_and_replays";
        }> = [
          {
            label: "(i) after temp written, before history",
            hookKey: "afterPreparedBeforeHistory",
            outcomeAfterRecovery: "rollback_and_replay_commits",
          },
          {
            label: "(ii) after history clone, before rename",
            hookKey: "afterHistoryBeforeRename",
            outcomeAfterRecovery: "rollback_and_replay_commits",
          },
          {
            label: "(iii) after rename, before commit",
            hookKey: "afterRenameBeforeCommitted",
            outcomeAfterRecovery: "committed_and_replays",
          },
          {
            label: "(iv) after committed, before returning answer",
            hookKey: "afterCommittedBeforeReturn",
            outcomeAfterRecovery: "committed_and_replays",
          },
        ];

        for (const scenario of crashPoints) {
          const fx = makeWorkspaceFixture();
          const threadId = ThreadId.make(`thread-crash-${scenario.hookKey}`);
          try {
            const h0Bytes = enc("H0-original");
            const h1Bytes = enc("H1-updated");
            const h0 = sha256Hex(h0Bytes);
            const h1 = sha256Hex(h1Bytes);
            const filePath = NodePath.join(fx.workspaceRoot, "Doc.docx");
            NodeFS.writeFileSync(filePath, h0Bytes);

            // Process 1: crash at injected point.
            yield* withDb(
              fx.dbPath,
              Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                yield* seedThreadRow(threadId, fx.workspaceRoot);
                const writer = yield* makeWorkFileWriter({
                  sql,
                  knownWorkspaceRoots: [fx.workspaceRoot],
                  hooks: {
                    [scenario.hookKey]: () =>
                      Effect.fail(
                        new WorkFileFaultError({ message: `Simulated crash ${scenario.label}` }),
                      ),
                  },
                });
                const exit = yield* Effect.exit(
                  writer.write({
                    threadId,
                    workspaceRoot: fx.workspaceRoot,
                    relativePath: "Doc.docx",
                    baseSha256: h0,
                    contents: h1Bytes,
                    writer: "user",
                    requestId: "req-crash-1",
                  }),
                );
                assert.isTrue(
                  Exit.isFailure(exit),
                  `Expected simulated crash for ${scenario.label}`,
                );
              }),
            );

            // Process 2: fresh WorkFileWriter starts -> runs startup recovery -> replays req-crash-1.
            yield* withDb(
              fx.dbPath,
              Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                const writer = yield* makeWorkFileWriter({
                  sql,
                  knownWorkspaceRoots: [fx.workspaceRoot],
                });

                // No leftover temp files in workspace after recovery.
                const leftoverTemps = NodeFS.readdirSync(fx.workspaceRoot).filter(
                  isWorkTempFileName,
                );
                assert.deepStrictEqual(leftoverTemps, []);

                if (scenario.outcomeAfterRecovery === "rollback_and_replay_commits") {
                  // (i) & (ii): target still H0, no DB record remains, resend applies once cleanly!
                  assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H0-original");
                  const rowsBeforeReplay =
                    yield* sql`SELECT * FROM work_file_write_log WHERE request_id = 'req-crash-1'`;
                  assert.strictEqual(rowsBeforeReplay.length, 0);

                  const replay = yield* writer.write({
                    threadId,
                    workspaceRoot: fx.workspaceRoot,
                    relativePath: "Doc.docx",
                    baseSha256: h0,
                    contents: h1Bytes,
                    writer: "user",
                    requestId: "req-crash-1",
                  });
                  assert.strictEqual(replay.status, "committed");
                  assert.strictEqual(replay.resultSha256, h1);
                  assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H1-updated");
                } else {
                  // (iii) & (iv): target is H1, history has H0 once, row is `committed`, resend -> already_committed!
                  assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H1-updated");
                  const rowsBeforeReplay = yield* sql<{ readonly state: string }>`
                    SELECT state FROM work_file_write_log WHERE request_id = 'req-crash-1'
                  `;
                  assert.deepStrictEqual(rowsBeforeReplay, [{ state: "committed" }]);

                  const historyBefore = yield* writer.listHistory({
                    workspaceRoot: fx.workspaceRoot,
                    relativePath: "Doc.docx",
                  });
                  assert.strictEqual(historyBefore.length, 1);
                  assert.strictEqual(historyBefore[0]?.sha256, h0);

                  const replay = yield* writer.write({
                    threadId,
                    workspaceRoot: fx.workspaceRoot,
                    relativePath: "Doc.docx",
                    baseSha256: h0,
                    contents: h1Bytes,
                    writer: "user",
                    requestId: "req-crash-1",
                  });
                  assert.deepStrictEqual(replay, {
                    status: "already_committed",
                    relativePath: "Doc.docx",
                    resultSha256: h1,
                    currentSha256: h1,
                  });
                  const historyAfter = yield* writer.listHistory({
                    workspaceRoot: fx.workspaceRoot,
                    relativePath: "Doc.docx",
                  });
                  assert.strictEqual(historyAfter.length, 1);
                }
              }),
            );
          } finally {
            fx.cleanup();
          }
        }

        // Legacy upgrade recovery: Interrupt recovery BETWEEN deleting a pre-existing `prepared`
        // row and unlinking its temp file, verify delete ALWAYS precedes unlink, restart, and
        // verify orphan temp is cleaned & replay applies once!
        const fxRev4 = makeWorkspaceFixture();
        const threadRev4 = ThreadId.make("thread-rev4-recovery-order");
        try {
          const h0Bytes = enc("H0-rev4");
          const h1Bytes = enc("H1-rev4");
          const h0 = sha256Hex(h0Bytes);
          const h1 = sha256Hex(h1Bytes);
          const filePath = NodePath.join(fxRev4.workspaceRoot, "Memo.docx");
          NodeFS.writeFileSync(filePath, h0Bytes);

          // Step 1: Seed a legacy `prepared` row + temp file on disk.
          yield* withDb(
            fxRev4.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* seedThreadRow(threadRev4, fxRev4.workspaceRoot);
              const realRoot = NodeFS.realpathSync(fxRev4.workspaceRoot);
              const tempName = ".atum-tmp-legacy-rev4.tmp";
              const tempPath = NodePath.join(realRoot, tempName);
              NodeFS.writeFileSync(tempPath, h1Bytes);
              yield* sql`
                INSERT INTO work_file_write_temps (thread_id, request_id, workspace_root, temp_path, reconciles)
                VALUES (${threadRev4}, 'req-rev4', ${realRoot}, ${tempPath}, NULL)
              `;
              yield* sql`
                INSERT INTO work_file_write_log (
                  thread_id, request_id, kind, path, base_sha256, result_sha256,
                  temp_file_name, expected_version, writer, state, live_request_ids,
                  window_id, editor_instance_id, at
                ) VALUES (
                  ${threadRev4}, 'req-rev4', 'write', 'Memo.docx',
                  ${h0}, ${h1}, ${tempName}, NULL, 'user', 'prepared', NULL,
                  NULL, NULL, '2026-12-13T12:00:00.000Z'
                )
              `;
            }),
          );

          // Step 2: Start recovery and crash RIGHT AFTER deleting `prepared` row, BEFORE unlinking temp file!
          const observedSteps: string[] = [];
          yield* withDb(
            fxRev4.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const writer = yield* makeWorkFileWriter({
                sql,
                autoRecover: false,
                hooks: {
                  onRecoveryStep: (step) =>
                    Effect.sync(() => {
                      observedSteps.push(step.action);
                    }),
                  afterRecoveryDeletePreparedBeforeUnlink: () =>
                    Effect.fail(
                      new WorkFileFaultError({
                        message: "crash between delete prepared and unlink",
                      }),
                    ),
                },
              });
              const recoveryExit = yield* Effect.exit(writer.recover());
              assert.isTrue(Exit.isFailure(recoveryExit));

              // Verify `delete_prepared_row` ran and committed BEFORE any unlink!
              assert.deepStrictEqual(observedSteps, ["delete_prepared_row"]);
              const remainingRows =
                yield* sql`SELECT * FROM work_file_write_log WHERE request_id = 'req-rev4'`;
              assert.strictEqual(remainingRows.length, 0);
              // Temp file is STILL on disk because we crashed before unlink!
              const temps = NodeFS.readdirSync(fxRev4.workspaceRoot).filter(isWorkTempFileName);
              assert.strictEqual(temps.length, 1);
              // Target is still H0!
              assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H0-rev4");
            }),
          );

          // Step 3: Restart cleanly -> orphan temp file is swept harmlessly -> replay applies once cleanly!
          yield* withDb(
            fxRev4.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const writer = yield* makeWorkFileWriter({
                sql,
              });
              assert.deepStrictEqual(
                NodeFS.readdirSync(fxRev4.workspaceRoot).filter(isWorkTempFileName),
                [],
              );
              assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H0-rev4");

              const replayed = yield* writer.write({
                threadId: threadRev4,
                workspaceRoot: fxRev4.workspaceRoot,
                relativePath: "Memo.docx",
                baseSha256: h0,
                contents: h1Bytes,
                writer: "user",
                requestId: "req-rev4",
              });
              assert.strictEqual(replayed.status, "committed");
              assert.strictEqual(replayed.resultSha256, h1);
              assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H1-rev4");
            }),
          );
        } finally {
          fxRev4.cleanup();
        }
      }),
  );

  it.effect(
    "C6 Replay after restore (H0 -> H1 -> lost ACK -> restore H0 -> replay R) with and without restart + new requestId",
    () =>
      Effect.gen(function* () {
        for (const withRestart of [false, true]) {
          const fx = makeWorkspaceFixture();
          const threadId = ThreadId.make(`thread-replay-restore-${withRestart}`);
          try {
            const h0Bytes = enc("H0-start");
            const h1Bytes = enc("H1-edit");
            const h0 = sha256Hex(h0Bytes);
            const h1 = sha256Hex(h1Bytes);
            const filePath = NodePath.join(fx.workspaceRoot, "Plan.docx");
            NodeFS.writeFileSync(filePath, h0Bytes);

            // Step 1: Write R moves H0 -> H1, answer dropped.
            yield* withDb(
              fx.dbPath,
              Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                yield* seedThreadRow(threadId, fx.workspaceRoot);
                const writer = yield* makeWorkFileWriter({
                  sql,
                  knownWorkspaceRoots: [fx.workspaceRoot],
                  hooks: {
                    afterCommittedBeforeReturn: ({ requestId }) =>
                      requestId === "R"
                        ? Effect.fail(new WorkFileFaultError({ message: "dropped ACK" }))
                        : Effect.void,
                  },
                });
                const dropped = yield* Effect.exit(
                  writer.write({
                    threadId,
                    workspaceRoot: fx.workspaceRoot,
                    relativePath: "Plan.docx",
                    baseSha256: h0,
                    contents: h1Bytes,
                    writer: "user",
                    requestId: "R",
                  }),
                );
                assert.isTrue(Exit.isFailure(dropped));
                assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H1-edit");

                // Step 2: User restores H0 from Version history (writer: 'restore', own requestId).
                const hist = yield* writer.listHistory({
                  workspaceRoot: fx.workspaceRoot,
                  relativePath: "Plan.docx",
                });
                assert.strictEqual(hist.length, 1);
                assert.strictEqual(hist[0]?.sha256, h0);

                const restored = yield* writer.restoreHistory({
                  threadId,
                  workspaceRoot: fx.workspaceRoot,
                  relativePath: "Plan.docx",
                  entryId: hist[0]!.entryId,
                  baseSha256: h1,
                  requestId: "R-restore-h0",
                });
                assert.strictEqual(restored.status, "committed");
                assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H0-start");

                if (!withRestart) {
                  // Step 3 (in-process): Replay R whose base H0 matches disk again -> already_committed!
                  const replay = yield* writer.write({
                    threadId,
                    workspaceRoot: fx.workspaceRoot,
                    relativePath: "Plan.docx",
                    baseSha256: h0,
                    contents: h1Bytes,
                    writer: "user",
                    requestId: "R",
                  });
                  assert.deepStrictEqual(replay, {
                    status: "already_committed",
                    relativePath: "Plan.docx",
                    resultSha256: h1,
                    currentSha256: h0,
                  });
                  // Disk MUST remain byte-identical to H0, no history entry added, H1 in history once.
                  assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H0-start");
                  const histAfter = yield* writer.listHistory({
                    workspaceRoot: fx.workspaceRoot,
                    relativePath: "Plan.docx",
                  });
                  assert.strictEqual(histAfter.length, 2);
                  assert.strictEqual(histAfter.filter((entry) => entry.sha256 === h1).length, 1);

                  // Same bytes under a NEW requestId IS applied as an ordinary new write!
                  const newReq = yield* writer.write({
                    threadId,
                    workspaceRoot: fx.workspaceRoot,
                    relativePath: "Plan.docx",
                    baseSha256: h0,
                    contents: h1Bytes,
                    writer: "user",
                    requestId: "R-new",
                  });
                  assert.strictEqual(newReq.status, "committed");
                  assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H1-edit");
                }
              }),
            );

            if (withRestart) {
              // Step 3 (after server restart): Fresh WorkFileWriter on same DB.
              yield* withDb(
                fx.dbPath,
                Effect.gen(function* () {
                  const sql = yield* SqlClient.SqlClient;
                  const writer = yield* makeWorkFileWriter({
                    sql,
                    knownWorkspaceRoots: [fx.workspaceRoot],
                  });
                  const replay = yield* writer.write({
                    threadId,
                    workspaceRoot: fx.workspaceRoot,
                    relativePath: "Plan.docx",
                    baseSha256: h0,
                    contents: h1Bytes,
                    writer: "user",
                    requestId: "R",
                  });
                  assert.deepStrictEqual(replay, {
                    status: "already_committed",
                    relativePath: "Plan.docx",
                    resultSha256: h1,
                    currentSha256: h0,
                  });
                  assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H0-start");

                  const histAfter = yield* writer.listHistory({
                    workspaceRoot: fx.workspaceRoot,
                    relativePath: "Plan.docx",
                  });
                  assert.strictEqual(histAfter.length, 2);
                  assert.strictEqual(histAfter.filter((entry) => entry.sha256 === h1).length, 1);

                  const newReq = yield* writer.write({
                    threadId,
                    workspaceRoot: fx.workspaceRoot,
                    relativePath: "Plan.docx",
                    baseSha256: h0,
                    contents: h1Bytes,
                    writer: "user",
                    requestId: "R-new-after-restart",
                  });
                  assert.strictEqual(newReq.status, "committed");
                  assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H1-edit");
                  assert.lengthOf(
                    yield* writer.listHistory({
                      workspaceRoot: fx.workspaceRoot,
                      relativePath: "Plan.docx",
                    }),
                    3,
                  );
                }),
              );
            }
          } finally {
            fx.cleanup();
          }
        }
      }),
  );

  it.live(
    "C4 & C5 Two windows: dirty conflict, stale export never promoted to flushed H1, clean commit, timeout & disconnect conflict",
    () =>
      Effect.gen(function* () {
        const fx = makeWorkspaceFixture();
        const threadId = ThreadId.make("thread-c4-c5");
        try {
          const h0Bytes = enc("H0-doc");
          const h1Bytes = enc("H1-user-autosave");
          const h2Bytes = enc("H2-assistant-edit");
          const h0 = sha256Hex(h0Bytes);
          const h1 = sha256Hex(h1Bytes);
          const h2 = sha256Hex(h2Bytes);
          const filePath = NodePath.join(fx.workspaceRoot, "Memo.docx");
          NodeFS.writeFileSync(filePath, h0Bytes);

          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* seedThreadRow(threadId, fx.workspaceRoot);
              const broker = yield* makeWorkPanelBroker({ sql });
              const writer = yield* makeWorkFileWriter({
                sql,
                broker,
                knownWorkspaceRoots: [fx.workspaceRoot],
              });

              NodeFS.symlinkSync(filePath, NodePath.join(fx.workspaceRoot, "alias.docx"));
              const streamA = yield* broker.connect("conn-A", {
                threadId,
                windowId: "win-A",
                openFiles: [{ relativePath: "alias.docx", editorInstanceId: "ed-A" }],
              });
              const streamB = yield* broker.connect("conn-B", {
                threadId,
                windowId: "win-B",
                openFiles: [{ relativePath: "Memo.docx", editorInstanceId: "ed-B" }],
              });

              let modeA: "dirty" | "clean_h1" | "drop" | "disconnect" = "dirty";
              let modeB: "clean_h0" | "clean_h1" = "clean_h0";

              const fiberA = yield* streamA.pipe(
                Stream.runForEach((ev) => {
                  if (ev.kind !== "flush") return Effect.void;
                  if (modeA === "dirty") {
                    return broker
                      .respond("conn-A", {
                        kind: "flush",
                        requestId: ev.requestId,
                        state: "dirty",
                        diskSha256: h0,
                        editorVersion: 2,
                      })
                      .pipe(Effect.ignore);
                  }
                  if (modeA === "clean_h1") {
                    return broker
                      .respond("conn-A", {
                        kind: "flush",
                        requestId: ev.requestId,
                        state: "clean",
                        diskSha256: h1,
                        editorVersion: 2,
                      })
                      .pipe(Effect.ignore);
                  }
                  if (modeA === "disconnect") {
                    return broker.disconnectConnection("conn-A");
                  }
                  return Effect.void; // drop answer -> timeout
                }),
                Effect.forkChild,
              );

              const fiberB = yield* streamB.pipe(
                Stream.runForEach((ev) => {
                  if (ev.kind !== "flush") return Effect.void;
                  return broker
                    .respond("conn-B", {
                      kind: "flush",
                      requestId: ev.requestId,
                      state: "clean",
                      diskSha256: modeB === "clean_h0" ? h0 : h1,
                      editorVersion: 1,
                    })
                    .pipe(Effect.ignore);
                }),
                Effect.forkChild,
              );

              // 1. A answers `dirty` -> conflict, nothing written.
              const dirtyRes = yield* Effect.result(
                writer.write({
                  threadId,
                  workspaceRoot: fx.workspaceRoot,
                  relativePath: "Memo.docx",
                  baseSha256: h0,
                  contents: h2Bytes,
                  writer: "assistant",
                  requestId: "req-a-1",
                }),
              );
              assert.strictEqual(dirtyRes._tag, "Failure");
              if (dirtyRes._tag === "Failure") {
                assert.strictEqual(dirtyRes.failure._tag, "WorkFileFlushConflictError");
              }
              assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H0-doc");

              // 2. A's autosave lands (H0 -> H1). Assistant retries with stale base H0 -> STALE_BASE { H1 } (C5!).
              const userSave = yield* writer.write({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Memo.docx",
                baseSha256: h0,
                contents: h1Bytes,
                writer: "user",
                requestId: "req-u-1",
              });
              assert.strictEqual(userSave.status, "committed");
              modeA = "clean_h1";
              modeB = "clean_h1";

              const staleExportRes = yield* Effect.result(
                writer.write({
                  threadId,
                  workspaceRoot: fx.workspaceRoot,
                  relativePath: "Memo.docx",
                  baseSha256: h0,
                  contents: h2Bytes,
                  writer: "assistant",
                  requestId: "req-a-stale",
                }),
              );
              assert.strictEqual(staleExportRes._tag, "Failure");
              if (staleExportRes._tag === "Failure") {
                assert.strictEqual(staleExportRes.failure._tag, "WorkFileStaleBaseError");
                if (staleExportRes.failure._tag === "WorkFileStaleBaseError") {
                  assert.strictEqual(staleExportRes.failure.currentSha256, h1);
                }
              }
              assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H1-user-autosave");

              modeB = "clean_h0";
              const mismatch = yield* Effect.result(
                writer.write({
                  threadId,
                  workspaceRoot: fx.workspaceRoot,
                  relativePath: "Memo.docx",
                  baseSha256: h1,
                  contents: h2Bytes,
                  writer: "assistant",
                  requestId: "req-mismatch",
                }),
              );
              assert.strictEqual(mismatch._tag, "Failure");
              if (mismatch._tag === "Failure")
                assert.strictEqual(mismatch.failure._tag, "WorkFileFlushConflictError");
              assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H1-user-autosave");
              modeB = "clean_h1";

              // 3. Agent re-reads at H1 and commits -> both answer clean with H1 -> succeeds (H2)!
              const commitOk = yield* writer.write({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Memo.docx",
                baseSha256: h1,
                contents: h2Bytes,
                writer: "assistant",
                requestId: "req-a-2",
              });
              assert.strictEqual(commitOk.status, "committed");
              assert.strictEqual(commitOk.resultSha256, h2);
              assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H2-assistant-edit");

              // 4. Drop A's flush answer -> timeout conflict, nothing written.
              modeA = "drop";
              const timeoutRes = yield* Effect.result(
                writer.write({
                  threadId,
                  workspaceRoot: fx.workspaceRoot,
                  relativePath: "Memo.docx",
                  baseSha256: h2,
                  contents: enc("H3-never"),
                  writer: "assistant",
                  requestId: "req-a-timeout",
                  flushTimeoutMs: 50,
                }),
              );
              assert.strictEqual(timeoutRes._tag, "Failure");
              if (timeoutRes._tag === "Failure") {
                assert.strictEqual(timeoutRes.failure._tag, "WorkFileFlushConflictError");
              }
              assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H2-assistant-edit");

              // 5. Close A's connection while flush is open -> conflict, nothing written.
              modeA = "disconnect";
              const discRes = yield* Effect.result(
                writer.write({
                  threadId,
                  workspaceRoot: fx.workspaceRoot,
                  relativePath: "Memo.docx",
                  baseSha256: h2,
                  contents: enc("H3-never-2"),
                  writer: "assistant",
                  requestId: "req-a-disc",
                }),
              );
              assert.strictEqual(discRes._tag, "Failure");
              if (discRes._tag === "Failure") {
                assert.strictEqual(discRes.failure._tag, "WorkFileFlushConflictError");
              }
              assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "H2-assistant-edit");

              yield* Fiber.interrupt(fiberA);
              yield* Fiber.interrupt(fiberB);
            }),
          );
        } finally {
          fx.cleanup();
        }
      }),
  );

  it.effect(
    "C7: turn-start snapshots cap at 32 open files and preserve bytes across shell overwrite",
    () =>
      Effect.gen(function* () {
        const fx = makeWorkspaceFixture();
        const threadId = ThreadId.make("thread-c7");
        try {
          const paths: string[] = [];
          for (let i = 0; i < 36; i += 1) {
            const name = `file-${String(i).padStart(2, "0")}.txt`;
            NodeFS.writeFileSync(NodePath.join(fx.workspaceRoot, name), `pre-turn-${i}`);
            paths.push(name);
          }

          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* seedThreadRow(threadId, fx.workspaceRoot);
              const writer = yield* makeWorkFileWriter({
                sql,
                knownWorkspaceRoots: [fx.workspaceRoot],
              });

              const snapshotted = yield* writer.snapshotTurnStart({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                openRelativePaths: paths,
              });
              assert.strictEqual(snapshotted.length, WORK_TURN_START_SNAPSHOT_MAX_FILES);

              // Simulate non-participating shell overwrite of file-00.txt.
              const target = NodePath.join(fx.workspaceRoot, "file-00.txt");
              yield* Effect.promise(() => NodeFSP.writeFile(target, "shell-overwritten"));

              const history = yield* writer.listHistory({
                workspaceRoot: fx.workspaceRoot,
                relativePath: "file-00.txt",
              });
              assert.strictEqual(history.length, 1);
              assert.strictEqual(history[0]?.writer, "turnstart");
              assert.strictEqual(history[0]?.sha256, sha256Hex(enc("pre-turn-0")));
              // The UI restores against the hash of the file as it is now.
              const current = yield* writer.readCurrentSha256({
                workspaceRoot: fx.workspaceRoot,
                relativePath: "file-00.txt",
              });
              assert.deepStrictEqual(current, {
                relativePath: "file-00.txt",
                currentSha256: sha256Hex(enc("shell-overwritten")),
              });
              const missing = yield* writer.readCurrentSha256({
                workspaceRoot: fx.workspaceRoot,
                relativePath: "not-here.txt",
              });
              assert.strictEqual(missing.currentSha256, null);

              // Restore pre-turn bytes via restoreHistory.
              const restored = yield* writer.restoreHistory({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "file-00.txt",
                entryId: history[0]!.entryId,
                baseSha256: sha256Hex(enc("shell-overwritten")),
                requestId: "req-restore-shell",
              });
              assert.strictEqual(restored.status, "committed");
              assert.strictEqual(NodeFS.readFileSync(target, "utf8"), "pre-turn-0");
            }),
          );
        } finally {
          fx.cleanup();
        }
      }),
  );

  it.effect(
    "Rev 4 Pruning + Hold Exemption: unresolved live hold survives >512 committed writes, >24h pruning, and restart; user/restore stay unblocked",
    () =>
      Effect.gen(function* () {
        const fx = makeWorkspaceFixture();
        const threadId = ThreadId.make("thread-prune-hold");
        try {
          const initialBytes = enc("initial-content");
          const initialSha = sha256Hex(initialBytes);
          const filePath = NodePath.join(fx.workspaceRoot, "Held.docx");
          NodeFS.writeFileSync(filePath, initialBytes);

          const startMs = Date.parse("2026-12-10T00:00:00.000Z");

          // Session 1: Create unresolved live hold (`dispatched` -> disconnect -> `unknown_outcome`),
          // insert 520 newer committed write rows, advance clock >24h, and prune.
          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* seedThreadRow(threadId, fx.workspaceRoot);
              const broker: WorkPanelBroker["Service"] = yield* makeWorkPanelBroker({
                sql,
                nowIso: () => Effect.succeed("2026-12-10T00:00:00.000Z" as never),
                hooks: {
                  afterLiveEditDispatched: () => broker.disconnectConnection("conn-held"),
                },
              });
              const writer = yield* makeWorkFileWriter({
                sql,
                broker,
                knownWorkspaceRoots: [fx.workspaceRoot],
              });

              yield* Effect.asVoid(
                broker.connect("conn-held", {
                  threadId,
                  windowId: "win-held",
                  openFiles: [{ relativePath: "Held.docx", editorInstanceId: "ed-held" }],
                }),
              );

              const dispatchRes = yield* broker.dispatchLiveEdit({
                threadId,
                connectionId: "conn-held",
                relativePath: "Held.docx",
                baseSha256: initialSha,
                expectedVersion: 1,
                operation: "insert",
                payload: { text: "hi" },
                requestId: "live-hold-1",
              });
              assert.strictEqual(dispatchRes.status, "unknown_outcome");

              // Insert 520 newer committed write rows (>512) all older than 24h at prune time.
              yield* sql.withTransaction(
                Effect.gen(function* () {
                  for (let i = 1; i <= 520; i += 1) {
                    const atIso = DateTime.formatIso(DateTime.makeUnsafe(startMs + i * 1000));
                    yield* sql`
                      INSERT INTO work_file_write_log (
                        thread_id, request_id, kind, path, base_sha256, result_sha256,
                        temp_file_name, expected_version, writer, state, live_request_ids, at
                      ) VALUES (
                        ${threadId}, ${`committed-${String(i).padStart(4, "0")}`}, 'write',
                        'Other.docx', ${initialSha}, ${initialSha}, NULL, NULL,
                        'user', 'committed', NULL, ${atIso}
                      )
                    `;
                  }
                }),
              );

              // Advance clock >48 hours and run pruning!
              const pruneReport = yield* writer.pruneWriteLog({
                nowMs: startMs + 48 * 60 * 60 * 1000,
              });
              // 520 committed rows -> keeps newest 512, deletes oldest 8; live hold EXEMPT!
              assert.strictEqual(pruneReport.deletedRows, 8);
              yield* sql`INSERT INTO work_file_write_log (thread_id,request_id,kind,path,writer,state,at)
                VALUES (${threadId},'expired-before-restart','write','Other.docx','user','committed','2020-01-01T00:00:00.000Z')`;
            }),
          );

          // Session 2 (after server restart): hold STILL blocks assistant writes, while user autosave & restore work!
          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const broker = yield* makeWorkPanelBroker({ sql });
              const writer = yield* makeWorkFileWriter({
                sql,
                broker,
                knownWorkspaceRoots: [fx.workspaceRoot],
                nowMs: () => startMs + 48 * 60 * 60 * 1000,
              });
              assert.lengthOf(
                yield* sql`SELECT * FROM work_file_write_log WHERE request_id = 'expired-before-restart'`,
                0,
              );

              const holds = yield* broker.listHeldPaths(threadId);
              assert.strictEqual(holds.length, 1);
              assert.strictEqual(holds[0]?.requestId, "live-hold-1");

              // Assistant write without `reconciles` is refused with RECONCILE_REQUIRED.
              const blocked = yield* Effect.result(
                writer.write({
                  threadId,
                  workspaceRoot: fx.workspaceRoot,
                  relativePath: "Held.docx",
                  baseSha256: initialSha,
                  contents: enc("assistant-blocked"),
                  writer: "assistant",
                  requestId: "req-a-blocked",
                }),
              );
              assert.strictEqual(blocked._tag, "Failure");
              if (blocked._tag === "Failure") {
                assert.strictEqual(blocked.failure._tag, "WorkFileReconcileRequiredError");
                if (blocked.failure._tag === "WorkFileReconcileRequiredError") {
                  assert.strictEqual(blocked.failure.requestId, "live-hold-1");
                }
              }

              // User autosave is NEVER blocked by a hold!
              const userBytes = enc("user-autosave-on-held");
              const userRes = yield* writer.write({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Held.docx",
                baseSha256: initialSha,
                contents: userBytes,
                writer: "user",
                requestId: "req-user-unblocked",
              });
              assert.strictEqual(userRes.status, "committed");

              // User restore is NEVER blocked by a hold!
              const hist = yield* writer.listHistory({
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Held.docx",
              });
              assert.strictEqual(hist.length, 1);
              const restoreRes = yield* writer.restoreHistory({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "Held.docx",
                entryId: hist[0]!.entryId,
                baseSha256: sha256Hex(userBytes),
                requestId: "req-restore-unblocked",
              });
              assert.strictEqual(restoreRes.status, "committed");
              assert.strictEqual(NodeFS.readFileSync(filePath, "utf8"), "initial-content");
            }),
          );
        } finally {
          fx.cleanup();
        }
      }),
  );

  it.effect(
    "serializes explicit recover() through recoveryGate and clears running state on exit",
    () =>
      Effect.gen(function* () {
        const fx = makeWorkspaceFixture();
        const threadId = ThreadId.make("thread-recovery-gate");
        try {
          yield* withDb(
            fx.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* seedThreadRow(threadId, fx.workspaceRoot);
              let inFlight = 0;
              let maxConcurrent = 0;
              const writer = yield* makeWorkFileWriter({
                sql,
                hooks: {
                  onRecoveryStep: () =>
                    Effect.sync(() => {
                      inFlight += 1;
                      maxConcurrent = Math.max(maxConcurrent, inFlight);
                    }).pipe(
                      Effect.andThen(Effect.yieldNow),
                      Effect.ensuring(
                        Effect.sync(() => {
                          inFlight -= 1;
                        }),
                      ),
                    ),
                },
              });
              // Drop an orphan temp file so onRecoveryStep fires during recovery.
              NodeFS.writeFileSync(
                NodePath.join(fx.workspaceRoot, ".atum-tmp-orphan-gate.tmp"),
                "orphan",
              );
              const [r1, r2] = yield* Effect.all(
                [
                  writer.recover({ knownWorkspaceRoots: [fx.workspaceRoot] }),
                  writer.recover({ knownWorkspaceRoots: [fx.workspaceRoot] }),
                ],
                { concurrency: "unbounded" },
              );
              assert.strictEqual(maxConcurrent, 1);
              assert.strictEqual(r1.removedOrphanTemps + r2.removedOrphanTemps, 1);
              const writeRes = yield* writer.write({
                threadId,
                workspaceRoot: fx.workspaceRoot,
                relativePath: "AfterRecover.txt",
                baseSha256: null,
                contents: enc("ok"),
                writer: "user",
                requestId: "req-after-recover",
              });
              assert.strictEqual(writeRes.status, "committed");
            }),
          );
        } finally {
          fx.cleanup();
        }
      }),
  );
});
