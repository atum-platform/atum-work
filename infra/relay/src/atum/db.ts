import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import * as Planetscale from "@alchemy.run/planetscale";
import * as Alchemy from "alchemy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

import { relayDatabaseMode } from "../dbConfig.ts";
import { externalPostgresOrigin } from "../externalPostgres.ts";
import { RelayObservability } from "../observability.ts";

export const AtumRelayObservability = Effect.gen(function* () {
  if (yield* Config.Boolean("ATUM_CONNECT_TRIAL").pipe(Config.withDefault(false))) return null;
  return yield* RelayObservability;
});

export const AtumPlanetscaleDatabase = Effect.gen(function* () {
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

// Metrics and stack outputs must respect the same provider selection as Hyperdrive.
export const selectedPlanetscaleDatabase = Effect.gen(function* () {
  const backend = yield* Config.String("RELAY_DATABASE_PROVIDER").pipe(
    Config.withDefault("external"),
  );
  return backend === "planetscale" ? yield* AtumPlanetscaleDatabase : undefined;
});

export const AtumRelayHyperdrive = Effect.gen(function* () {
  const { stage } = yield* Alchemy.Stack;
  const database = yield* selectedPlanetscaleDatabase;
  const trial = yield* Config.Boolean("ATUM_CONNECT_TRIAL").pipe(Config.withDefault(false));
  const origin = database
    ? database.runtimeRole.origin
    : externalPostgresOrigin(
        Redacted.value(yield* Config.Redacted("RELAY_ORIGIN_DATABASE_URL")),
        yield* Config.String("RELAY_POSTGRES_VPC_SERVICE_ID").pipe(Config.withDefault("")),
      );
  return yield* Cloudflare.Hyperdrive.Connection("RelayHyperdrive", {
    origin,
    caching: {
      disabled: true,
    },
    originConnectionLimit:
      !database || trial ? 5 : relayDatabaseMode(stage) === "shared-database" ? 120 : 40,
  });
});
