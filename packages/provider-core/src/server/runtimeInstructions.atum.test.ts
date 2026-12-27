import { assert, describe, it } from "@effect/vitest";

import { buildAtumRuntimeInstructions as buildRuntimeInstructions } from "@t3tools/shared/workInstructions";

describe("buildRuntimeInstructions (Atum Work)", () => {
  it("orients Atum Work agents authoritatively and suppresses PR/git instructions in non-git workspaces", () => {
    const nonGitWork = buildRuntimeInstructions({
      harness: "Claude Code",
      workPresentation: true,
      model: "claude-sonnet-4-6",
      runtimePolicy: { cwd: "/Users/alice/Documents/deck", isGitRepository: false },
    });
    assert.include(nonGitWork, "You are running in Atum Work through the Claude Code harness");
    assert.notInclude(nonGitWork, "In case you're asked");
    assert.include(nonGitWork, "right-hand side panel");
    assert.include(nonGitWork, "lineage card");
    assert.notInclude(nonGitWork, "<pull_request_linking>");
    assert.notInclude(nonGitWork, "T3 Code");

    const nonGitMultiFolder = buildRuntimeInstructions({
      harness: "Codex",
      workPresentation: true,
      runtimePolicy: {
        cwd: "/work/notes",
        workspace: {
          folders: [{ name: "notes", path: "/work/notes", isGitRepository: false }],
          extraRoots: [],
        },
      },
    });
    assert.notInclude(nonGitMultiFolder, "<pull_request_linking>");
    assert.include(nonGitMultiFolder, "This workspace spans several folders.");
    assert.notInclude(nonGitMultiFolder, "commit each one separately");

    const gitWork = buildRuntimeInstructions({
      harness: "Codex",
      workPresentation: true,
      runtimePolicy: { cwd: "/work/repo", isGitRepository: true },
    });
    assert.include(gitWork, "<pull_request_linking>");
    assert.notInclude(gitWork, "T3 Code");

    const nonGitCodeMode = buildRuntimeInstructions({
      harness: "Codex",
      workPresentation: false,
      runtimePolicy: { cwd: "/work/plain", isGitRepository: false },
    });
    assert.include(nonGitCodeMode, "<pull_request_linking>");
  });
});
