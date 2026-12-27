import * as NodeAssert from "node:assert/strict";

import { T3_CODE_DEVICE_TOOL_INSTRUCTIONS } from "@t3tools/provider-core/server/orchestrationInstructions";
import { assertWorkBrandText } from "@t3tools/shared/workBrandCheck";
import { describe, it } from "vite-plus/test";

import {
  buildAtumCodexAdditionalContext as buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./WorkCodexDeveloperInstructions.ts";

function runtimeInstructions(runtime: Parameters<typeof buildCodexAdditionalContext>[0]) {
  return buildCodexAdditionalContext(runtime).t3_code_runtime!.value;
}

describe("Codex runtime context", () => {
  it("flattens multiline metadata into single-line runtime info", () => {
    const instructions = runtimeInstructions({
      model: "gpt\n5.3\ncodex",
      reasoningEffort: " high\neffort ",
    });

    NodeAssert.match(instructions, /as gpt 5\.3 codex with high effort reasoning effort/);
    NodeAssert.doesNotMatch(instructions, /<runtime_info>[^<]*\n/);
  });
});

describe("Codex orchestration context", () => {
  it("routes subagents native first, delegate_task for the rest", () => {
    const orchestration = Object.entries(buildCodexAdditionalContext({ model: "gpt-6.1-sol" }))
      .filter(([key]) => key.startsWith("t3_code_orchestration_"))
      .map(([, entry]) => entry.value)
      .join("\n");

    NodeAssert.ok(orchestration.includes("use your native tool when the child uses your provider"));
    NodeAssert.ok(orchestration.includes("`run_in_background:false`"));
    NodeAssert.ok(orchestration.includes("another provider's model (native types too)"));
    NodeAssert.ok(
      orchestration.includes("Background agent: `delegate_task`, never a background `Agent`."),
    );
    NodeAssert.ok(
      orchestration.includes("Start a new `delegate_task` by default for reviews and re-checks."),
    );
    NodeAssert.ok(!orchestration.includes("inheritedOptions"));
    NodeAssert.ok(!orchestration.includes("Prefer native"));
    // The ACP terminal fallback is ACP-only; Codex agents never need it.
    NodeAssert.ok(!orchestration.includes("acp-mcp-call"));
  });
});

describe("Codex device context", () => {
  it("adds the shared device block only when the session holds device access", () => {
    const tools = (device: boolean) =>
      buildCodexAdditionalContext({ model: "gpt-6.1-sol" }, { browser: true, device }).t3_code_tools
        ?.value ?? "";

    NodeAssert.ok(tools(true).includes(T3_CODE_DEVICE_TOOL_INSTRUCTIONS));
    NodeAssert.ok(!tools(true).includes("ToolSearch"));
    NodeAssert.ok(!tools(false).includes("## T3 Code devices"));
  });
});

describe("Codex Atum Work context", () => {
  it.each([true, false] as const)(
    "keeps every Work entry under the 4,000-byte cap and brand-clean (isGitRepository=%s)",
    (isGitRepository) => {
      const context = buildCodexAdditionalContext(
        {
          model: "gpt-6.1-sol",
          modelName: "GPT-6.1 Sol",
          reasoningEffort: "high",
          workPresentation: true,
          runtimePolicy: { isGitRepository },
        },
        { browser: true, device: true },
      );

      for (const [key, entry] of Object.entries(context)) {
        const bytes = Buffer.byteLength(entry.value, "utf8");
        NodeAssert.ok(
          bytes <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
          `${key}: ${bytes} UTF-8 bytes exceeds Codex's per-entry cap`,
        );
        assertWorkBrandText(`codex-work/${key}`, entry.value);
      }

      const combined = Object.values(context)
        .map((entry) => entry.value)
        .join("\n");
      NodeAssert.ok(combined.includes("Choosing & orchestrating models"));
      NodeAssert.ok(combined.includes("orchestrator_capabilities"));
      if (isGitRepository) {
        NodeAssert.ok(combined.includes("<pull_request_linking>"));
        NodeAssert.ok(combined.includes('isolation:"worktree"'));
      } else {
        NodeAssert.ok(!combined.includes("<pull_request_linking>"));
        NodeAssert.ok(!combined.includes("worktree"));
      }
    },
  );
});
