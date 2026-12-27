// oxlint-disable effecttsgo/node-builtin-import -- creates temp directories and symlinks to verify company path containment cache
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { canonicalizeCompanyPath, type CompanyModeActive } from "./companyMode.ts";
import {
  assertPathInsideCompanyRoot,
  canonicalizeCompanyPathCached,
  clearCompanyPathCache,
} from "./companyProjectGuard.ts";

describe("companyProjectGuard canonical path cache (Wave 5 P2)", () => {
  it("caches canonicalized paths within TTL and expires after TTL", () => {
    clearCompanyPathCache();
    let nowMs = 1_000;
    let resolveCalls = 0;
    const resolver = (target: string) => {
      resolveCalls += 1;
      return `/canonical${target}`;
    };

    expect(
      canonicalizeCompanyPathCached("/workspace/a", { now: () => nowMs, resolve: resolver }),
    ).toBe("/canonical/workspace/a");
    expect(resolveCalls).toBe(1);

    // Within TTL -> cache hit, zero extra realpath calls.
    nowMs = 4_000;
    expect(
      canonicalizeCompanyPathCached("/workspace/a", { now: () => nowMs, resolve: resolver }),
    ).toBe("/canonical/workspace/a");
    expect(resolveCalls).toBe(1);

    // Past 5s TTL -> refreshes.
    nowMs = 7_000;
    expect(
      canonicalizeCompanyPathCached("/workspace/a", { now: () => nowMs, resolve: resolver }),
    ).toBe("/canonical/workspace/a");
    expect(resolveCalls).toBe(2);
    clearCompanyPathCache();
  });

  it.effect(
    "uses precomputed canonicalWorkspaceRoot while still rejecting symlink escapes outside root",
    () =>
      Effect.gen(function* () {
        clearCompanyPathCache();
        const base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-company-guard-perf-"));
        try {
          const root = NodePath.join(base, "company-root");
          const inside = NodePath.join(root, "sub");
          const outside = NodePath.join(base, "outside");
          NodeFS.mkdirSync(inside, { recursive: true });
          NodeFS.mkdirSync(outside, { recursive: true });
          const escapingLink = NodePath.join(root, "escape-link");
          NodeFS.symlinkSync(outside, escapingLink);

          const canonicalRoot = canonicalizeCompanyPath(root);
          const active = {
            companyId: "co_perf",
            designation: { id: "des_perf", epoch: 1 },
            homeId: "home_perf",
            binding: { designation: "des_perf", homeId: "home_perf" },
            boundProjectId: ProjectId.make("project:co-perf"),
            workspaceRoot: root,
            canonicalWorkspaceRoot: canonicalRoot,
          } as unknown as CompanyModeActive;

          yield* assertPathInsideCompanyRoot(active, inside, "Subdir");

          const escapeExit = yield* Effect.exit(
            assertPathInsideCompanyRoot(active, escapingLink, "Escape"),
          );
          expect(Exit.isFailure(escapeExit)).toBe(true);
        } finally {
          clearCompanyPathCache();
          NodeFS.rmSync(base, { recursive: true, force: true });
        }
      }),
  );
});
