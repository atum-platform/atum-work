import { assert, describe, it } from "@effect/vitest";
import { acpCompatibilityKeys, assertWorkBrandText } from "@t3tools/shared/workBrandCheck";

import {
  atumAcpPromptWithInstructions as t3AcpPromptWithInstructions,
  workOrchestrationInstructions,
  workOrchestrationSections,
} from "@t3tools/shared/workInstructions";

describe("Atum Work orchestration instructions", () => {
  it("delivers an authoritative Atum Work charter with model routing and omits git/worktree rules for non-git workspaces", () => {
    const encoder = new TextEncoder();
    for (const isGitWorkspace of [true, false] as const) {
      const sections = workOrchestrationSections({ isGitWorkspace });
      assert.isAtLeast(sections.length, 2);
      for (const section of sections) {
        assert.isBelow(encoder.encode(section).byteLength, 4000);
        assertWorkBrandText(`work-section-${String(isGitWorkspace)}`, section);
      }
      const combined = workOrchestrationInstructions({ isGitWorkspace });
      assert.include(combined, "Atum Work");
      assert.include(combined, "orchestrator_capabilities");
      assert.include(combined, "delegate_task");
      assert.include(combined, "html_preview");
      assert.include(combined, "html_render");
      assert.include(combined, "Claude / Opus / Sonnet");
      assert.include(combined, "Codex / GPT / Sol");
      assert.include(combined, "Gemini / Neon");
      assert.include(combined, "**Atum**");
      if (isGitWorkspace) {
        assert.include(combined, 'isolation:"worktree"');
        assert.include(combined, "workspaceStrategy");
      } else {
        assert.notInclude(combined, "worktree");
        assert.notInclude(combined, "workspaceStrategy");
        assert.notInclude(combined, "remote/branch");
      }
    }

    const acpNonGit = t3AcpPromptWithInstructions({
      prompt: "Build a slide deck.",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: true,
        workPresentation: true,
        isGitWorkspace: false,
      },
    });
    assertWorkBrandText("acp-work-non-git", acpNonGit, acpCompatibilityKeys);
    assert.include(acpNonGit, "<atum_work_instructions>");
    assert.include(acpNonGit, "Choosing & orchestrating models");
    assert.notInclude(acpNonGit, "worktree");
  });
});
