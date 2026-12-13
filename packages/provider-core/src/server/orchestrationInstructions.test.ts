import { assert, describe, it } from "@effect/vitest";
import { acpCompatibilityKeys, assertWorkBrandText } from "@t3tools/shared/workBrandCheck";

import {
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
  workOrchestrationInstructions,
  workOrchestrationSections,
} from "./orchestrationInstructions.ts";

describe("T3 device instructions", () => {
  it("reach OpenCode and Cursor only when the session holds device access", () => {
    assert.include(t3OrchestrationSystemPrompt(true, true), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(t3OrchestrationSystemPrompt(true, false), "## T3 Code devices");
    assert.isUndefined(t3OrchestrationSystemPrompt(false, true));

    const firstRun = (hasDeviceTools: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      });
    assert.include(firstRun(true), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(firstRun(false), "## T3 Code devices");

    const laterRun = (deviceInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: true,
        orchestrationDelivered: true,
        deviceInstructionsDelivered,
      });
    assert.include(laterRun(false), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(laterRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(laterRun(true), "Check the login screen.");

    // A provider's own guidance reaches a conversation that already had the rest.
    const providerRun = (providerInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = { interactionMode: "default", hasT3Mcp: true, hasDeviceTools: false } as const;
    const withDevices = t3AcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    assert.include(withDevices, T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      t3AcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "## T3 Code devices");
    const withProxy = t3AcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });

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
