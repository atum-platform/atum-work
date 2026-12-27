import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { createOfficeSessionPool } from "../mcp/toolkits/work/betterOfficeMcp.ts";
import * as DesktopPeerAuthority from "./desktopPeer/authority.ts";
import { CurrentDesktopPeerConnector } from "./desktopPeer/connector.ts";

describe("BetterOffice demand-driven idle sweeper (Wave 5 P4)", () => {
  it("keeps sweeper disarmed at boot, arms on first active session, and disarms when idle or closed", async () => {
    let nowMs = 1_000;
    const closed: Array<string> = [];
    const pool = createOfficeSessionPool<{ readonly id: string }>({
      idleTtlMs: 100,
      sweepIntervalMs: 60_000,
      now: () => nowMs,
      createSession: async (root) => ({ id: root }),
      closeSession: async (session) => {
        closed.push(session.id);
      },
    });

    // Zero boot timers while no BetterOffice session is active.
    expect(pool.size()).toBe(0);
    expect(pool.isSweeperArmed()).toBe(false);

    await pool.useSession(ThreadId.make("thread:office-1"), "/tmp/ws-1", async (session) => {
      expect(session.id).toBe("/tmp/ws-1");
    });
    expect(pool.size()).toBe(1);
    expect(pool.isSweeperArmed()).toBe(true);

    // Once all idle sessions evict, the sweeper timer disarms automatically.
    nowMs += 200;
    const evicted = await pool.evictIdle();
    expect(evicted).toBe(1);
    expect(closed).toEqual(["/tmp/ws-1"]);
    expect(pool.size()).toBe(0);
    expect(pool.isSweeperArmed()).toBe(false);

    // Re-arm on a new session, then disarm immediately on closeAll().
    await pool.useSession(ThreadId.make("thread:office-2"), "/tmp/ws-2", async () => "ok");
    expect(pool.isSweeperArmed()).toBe(true);
    await pool.closeAll();
    expect(pool.size()).toBe(0);
    expect(pool.isSweeperArmed()).toBe(false);
  });
});

describe("DesktopPeerAuthority liveRefs idle short-circuit (Wave 5 P4)", () => {
  it.effect("short-circuits SQLite reads once seeded empty until bindGrant activates a peer", () =>
    Effect.gen(function* () {
      let sqlCalls = 0;
      const fakeSql = ((strings: TemplateStringsArray) => {
        sqlCalls += 1;
        const query = strings.join(" ");
        if (query.includes("sqlite_master")) {
          return Effect.succeed([{ present: 1 }]);
        }
        return Effect.succeed([]);
      }) as unknown as SqlClient.SqlClient;
      (fakeSql as unknown as Record<string, unknown>).withTransaction = <A, E, R>(
        effect: Effect.Effect<A, E, R>,
      ) => effect;
      (fakeSql as unknown as Record<string, unknown>).insert = (row: unknown) => row;

      const fakeConnector = {
        verify: () => Effect.die("unused"),
      } as unknown as (typeof CurrentDesktopPeerConnector)["Service"];

      const layer = DesktopPeerAuthority.layer.pipe(
        Layer.provide(Layer.succeed(SqlClient.SqlClient, fakeSql)),
        Layer.provide(Layer.succeed(CurrentDesktopPeerConnector, fakeConnector)),
      );

      yield* Effect.gen(function* () {
        const authority = yield* DesktopPeerAuthority.DesktopPeerAuthority;

        // First call seeds from SQLite and discovers zero active peers.
        expect(yield* authority.liveRefs).toEqual([]);
        const callsAfterSeed = sqlCalls;
        expect(callsAfterSeed).toBeGreaterThan(0);

        // Subsequent reconcile ticks short-circuit in memory with zero SQLite queries.
        expect(yield* authority.liveRefs).toEqual([]);
        expect(yield* authority.liveRefs).toEqual([]);
        expect(sqlCalls).toBe(callsAfterSeed);
      }).pipe(Effect.provide(layer));
    }),
  );
});
