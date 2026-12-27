import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

import { createManagedRelaySession } from "./atumManagedRelayState.ts";

const clerkToken = (exp: number) =>
  `header.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.sig`;

describe("managedRelayState (Atum extensions)", () => {
  it.effect("reads a fresh host assertion for every Atum operation", () =>
    Effect.gen(function* () {
      const readClerkToken = vi.fn(async () => clerkToken(4_102_444_800));
      const session = createManagedRelaySession({
        accountId: "owner",
        cacheToken: false,
        readClerkToken,
      });
      yield* session.readClerkToken();
      yield* session.readClerkToken();
      expect(readClerkToken).toHaveBeenCalledTimes(2);
    }),
  );
});
