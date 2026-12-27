// oxlint-disable effecttsgo/node-builtin-import -- creates temp directories and symlinks to verify company path containment after directory changes
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { canonicalizeCompanyPath, type CompanyModeActive } from "./companyMode.ts";
import { assertPathInsideCompanyRoot } from "./companyProjectGuard.ts";

describe("companyProjectGuard canonical workspace root (Wave 5 P2)", () => {
  it.effect(
    "uses precomputed canonicalWorkspaceRoot while still rejecting symlink escapes outside root",
    () =>
      Effect.gen(function* () {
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

          const leaf = NodePath.join(inside, "future");
          yield* assertPathInsideCompanyRoot(active, leaf, "Missing child");
          NodeFS.rmdirSync(inside);
          NodeFS.symlinkSync(outside, inside);
          for (const candidate of [inside, leaf]) {
            expect(
              Exit.isFailure(
                yield* Effect.exit(
                  assertPathInsideCompanyRoot(active, candidate, "Changed parent"),
                ),
              ),
            ).toBe(true);
          }
          const escapeExit = yield* Effect.exit(
            assertPathInsideCompanyRoot(active, escapingLink, "Escape"),
          );
          expect(Exit.isFailure(escapeExit)).toBe(true);
        } finally {
          NodeFS.rmSync(base, { recursive: true, force: true });
        }
      }),
  );
});
