import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ServerConfig from "../config.ts";
import { hasPendingAtumMigrations } from "../persistence/AtumMigrations/AtumMigrations.ts";
import { initializeV2Database } from "../persistence/initializeV2Database.ts";
import {
  BUILD_MIGRATION_HEAD,
  checkMigrations,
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

export const layerFromPath = (dbPath: string) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });
      const clientLayer = NodeSqliteClient.layer({ filename: dbPath });
      return layerServerSetup.pipe(Layer.provideMerge(clientLayer));
    }),
  );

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
