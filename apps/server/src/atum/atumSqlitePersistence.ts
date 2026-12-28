import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as SqlError from "effect/sql/SqlError";
import { SqliteClientLayer } from "../persistence/Sqlite.ts";
import { missingDatabaseError } from "../persistence/databaseMigrationHead.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ServerConfig from "../config.ts";
import { hasPendingAtumMigrations } from "../persistence/AtumMigrations/AtumMigrations.ts";
import { initializeV2Database } from "../persistence/initializeV2Database.ts";
import {
  BUILD_MIGRATION_HEAD,
  checkMigrations,
  checkDatabaseFile,
  isDatabaseBusy,
  runMigrations,
} from "../persistence/Migrations.ts";
import {
  assertMigrationHistoryCompatible,
  AtumSqliteServerMode,
} from "./atumMigrations.ts";

const WAL_SIZE_LIMIT_BYTES = 128 * 1024 * 1024;
const BUSY_TIMEOUT_MS = 5_000;
const SQLITE_RETRY_BASE_DELAY_MS = 25;
const SQLITE_RETRY_MAX_ATTEMPTS = 8;

const setupRetry = Effect.fn("AtumSqlitePersistence.setupRetry")(function* <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) {
  let attempt = 0;
  while (true) {
    const result = yield* Effect.result(effect);
    if (result._tag === "Success") return result.success;
    if (!isDatabaseBusy(result.failure) || attempt >= SQLITE_RETRY_MAX_ATTEMPTS) {
      return yield* Effect.fail(result.failure);
    }
    const delayMs = SQLITE_RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
    attempt += 1;
    yield* Effect.sleep(`${delayMs} millis`);
  }
});

const layerServerSetup = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* setupRetry(
      Effect.gen(function* () {
        yield* sql`PRAGMA foreign_keys = ON;`;
        yield* sql.unsafe(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
        const tables = yield* sql<{
          readonly count: number;
        }>`SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'table'`;
        // Reject incompatible migration histories before switching journal_mode to WAL so an
        // incompatible existing database stays byte-identical on disk.
        if ((tables[0]?.count ?? 0) > 0) {
          yield* assertMigrationHistoryCompatible();
        }
        const { latest } = yield* checkMigrations().pipe(
          Effect.provideService(AtumSqliteServerMode, true),
        );
        if (tables[0]?.count === 0) yield* sql`PRAGMA auto_vacuum = INCREMENTAL;`;
        yield* sql`PRAGMA journal_mode = WAL;`;
        yield* sql`PRAGMA synchronous = NORMAL;`;
        yield* sql`PRAGMA checkpoint_fullfsync = ON;`;
        yield* sql.unsafe(`PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES};`);
        if (latest < BUILD_MIGRATION_HEAD || (yield* hasPendingAtumMigrations())) {
          yield* sql`PRAGMA temp_store = FILE;`;
          yield* runMigrations().pipe(Effect.provideService(AtumSqliteServerMode, true));
        }
        yield* sql`PRAGMA temp_store = MEMORY;`;
        yield* sql`PRAGMA cache_size = -16000;`;
        yield* sql`PRAGMA mmap_size = 67108864;`;
        const statTables = yield* sql`SELECT 1 FROM sqlite_schema WHERE name = 'sqlite_stat1'`;
        if (statTables.length > 0) {
          yield* sql`DELETE FROM sqlite_stat1`;
          yield* sql`ANALYZE sqlite_schema`;
        }
      }),
    );
  }).pipe(Effect.withSpan("AtumSqlite.setup")),
);

// SQLITE_CORRUPT and SQLITE_NOTADB; node:sqlite reports extended codes whose low byte is the primary code.
const DAMAGED_SQLITE_CODES = new Set([11, 26]);

const isDamagedDatabase = (error: SqlError.SqlError): boolean => {
  const seen = new Set<unknown>();
  let cause: unknown = error.cause;
  while (Predicate.isObject(cause) && !seen.has(cause)) {
    seen.add(cause);
    if (typeof cause.errcode === "number" && DAMAGED_SQLITE_CODES.has(cause.errcode & 0xff)) {
      return true;
    }
    cause = cause.cause;
  }
  return false;
};

// Keeps the SqlError type so callers' error channels do not change; the original stays as the cause.
const damagedDatabaseError = (dbPath: string, cause: SqlError.SqlError) =>
  new SqlError.SqlError({
    reason: new SqlError.UnknownError({
      cause,
      operation: "open",
      message: `The T3 Code database at ${dbPath} is damaged or is not a SQLite database, so T3 Code cannot start. To recover, quit T3 Code, then move that file and any -wal and -shm files next to it out of the folder, or replace them with a backup. T3 Code creates a new database on the next start.`,
    }),
  });

const makeLayerFromPath = <E, R>(makeSetup: (dbPath: string) => Layer.Layer<never, E, R>) =>
  Effect.fn("makeSqlitePersistenceLive")(function* (dbPath: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sqliteClientLayer = yield* SqliteClientLayer;
    yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });

    const openError = <A>(error: A) =>
      SqlError.isSqlError(error) && isDamagedDatabase(error)
        ? damagedDatabaseError(dbPath, error)
        : error;
    const resolved = yield* fs.realPath(dbPath).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.undefined,
      ),
    );
    if (resolved === undefined) {
      const error = missingDatabaseError(dbPath);
      if (error) return yield* error;
    } else if (yield* fs.exists(`${resolved}-wal`)) {
      yield* checkDatabaseFile(dbPath, { sqliteClientLayer }).pipe(
        // On contention the worker waits up to five seconds without blocking the event loop.
        Effect.catchIf(isDatabaseBusy, () =>
          checkDatabaseFile(dbPath, { writerWorker: true, sqliteClientLayer }),
        ),
        Effect.mapError(openError),
      );
    }
    return Layer.provideMerge(
      makeSetup(dbPath),
      sqliteClientLayer({
        filename: dbPath,
        readerWorker: true,
        // A slow disk then delays writes instead of freezing every client.
        writerWorker: true,
        spanAttributes: {
          "db.name": path.basename(dbPath),
          "service.name": "t3code-server",
        },
      }),
    ).pipe(
      Layer.catchTag("SqlError", (error) =>
        Layer.effect(SqlClient.SqlClient, Effect.fail(openError(error))),
      ),
    );
  }, Layer.unwrap);

export const layerFromPath = makeLayerFromPath(() => layerServerSetup);

export const layerConfig = Layer.unwrap(
  Effect.gen(function* () {
    const { dbPath } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });
    yield* initializeV2Database(dbPath);
    return layerFromPath(dbPath);
  }),
);

export const layerMemory = layerServerSetup.pipe(
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);
