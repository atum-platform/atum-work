import type { PgClient } from "@effect/sql-pg/PgClient";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import * as Planetscale from "@alchemy.run/planetscale";
import * as Alchemy from "alchemy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import type { EffectPgDatabase } from "drizzle-orm/effect-postgres";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { externalPostgresOrigin } from "./externalPostgres.ts";

import { relayDatabaseMode } from "./dbConfig.ts";

export class RelayDb extends Context.Service<
  RelayDb,
  EffectPgDatabase & {
    readonly $client: PgClient;
  }
>()("t3code-relay/db/RelayDb") {}

export class RelayTransactions extends Context.Service<
  RelayTransactions,
  {
    readonly withTransaction: RelayDb["Service"]["$client"]["withTransaction"];
  }
>()("t3code-relay/db/RelayTransactions") {
  static readonly layer = Layer.effect(
    RelayTransactions,
    Effect.gen(function* () {
      const db = yield* RelayDb;
      return RelayTransactions.of({
        withTransaction: db.$client.withTransaction,
      });
    }),
  );
}

export const PlanetscaleDatabase = Effect.gen(function* () {
  const { stage } = yield* Alchemy.Stack;
  const schema = yield* Drizzle.Schema("RelaySchema", {
    schema: "./src/persistence/schema.ts",
    out: "./migrations/postgres",
    dialect: "postgres",
  });

  const trial = yield* Config.Boolean("ATUM_CONNECT_TRIAL").pipe(Config.withDefault(false));
  const mode = trial ? "shared-database" : relayDatabaseMode(stage);
  const database =
    mode === "shared-database"
      ? yield* Planetscale.PostgresDatabase("RelayPostgresDatabase", {
          name: trial ? "atumconnect-trial" : "t3coderelay",
          region: { slug: trial ? "ap-southeast" : "us-west" },
          clusterSize: trial ? "PS_5" : "PS_640",
          migrations: { dir: schema.out, table: "relay_migrations" },
          replicas: trial ? 0 : 2,
        }).pipe(trial ? RemovalPolicy.retain() : RemovalPolicy.protect())
      : yield* Planetscale.PostgresDatabase.ref("RelayPostgresDatabase", {
          stage: "prod",
        });
  const branch =
    mode === "stage-branch"
      ? yield* Planetscale.PostgresBranch("RelayPostgresBranch", {
          database,
          migrations: { dir: schema.out, table: "relay_migrations" },
        })
      : undefined;

  const runtimeRole = yield* Planetscale.PostgresRole("RelayPostgresRuntimeRole", {
    database,
    ...(branch ? { branch } : {}),
    inheritedRoles: ["pg_read_all_data", "pg_write_all_data"],
  });

  return { branch, database, runtimeRole };
});

export const RelayHyperdrive = Effect.gen(function* () {
  const { stage } = yield* Alchemy.Stack;
  const backend = yield* Config.String("RELAY_DATABASE_PROVIDER").pipe(
    Config.withDefault("external"),
  );
  const trial = yield* Config.Boolean("ATUM_CONNECT_TRIAL").pipe(Config.withDefault(false));
  const origin =
    backend === "planetscale"
      ? (() => {
          return PlanetscaleDatabase.pipe(
            Effect.map(({ runtimeRole }) =>
              // Through PgBouncer: direct connections cap Hyperdrive at Postgres's max_connections (100).
              // PlanetScale routes `user|bouncer` on port 6432 to that dedicated bouncer.
              relayDatabaseMode(stage) === "shared-database"
                ? Output.map(runtimeRole.pooledOrigin, (pooled) => ({
                    ...pooled,
                    user: `${pooled.user}|${RELAY_DEDICATED_PGBOUNCER}`,
                  }))
                : runtimeRole.pooledOrigin,
            ),
          );
        })()
      : Effect.succeed(
          externalPostgresOrigin(
            Redacted.value(yield* Config.Redacted("RELAY_ORIGIN_DATABASE_URL")),
            yield* Config.String("RELAY_POSTGRES_VPC_SERVICE_ID").pipe(Config.withDefault("")),
          ),
        );
  return yield* Cloudflare.Hyperdrive.Connection("RelayHyperdrive", {
    // Hyperdrive pools connections itself, so a PgBouncer in front of Postgres only adds work.
    // Hyperdrive opens every connection the limit allows, and Postgres burns more CPU per query
    // as backends grow: 150 cost ~10 points of CPU on PS-320. Hyperdrive splits the limit across
    // its regional pools, and at 80 the busiest pool (16) queued clients at peak on PS-640.
    origin: runtimeRole.origin,
    caching: {
      disabled: true,
    },
    originConnectionLimit: relayDatabaseMode(stage) === "shared-database" ? 120 : 40,
  });
});
