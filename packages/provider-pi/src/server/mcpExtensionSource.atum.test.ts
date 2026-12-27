import { assert, describe, it } from "@effect/vitest";
import { PULL_REQUEST_LINKING_INSTRUCTIONS } from "@t3tools/provider-core/server/runtimeInstructions";
import { loadMcpBridge } from "./mcpBridge.atum.testkit.ts";

const discoveryContext = { ui: { notify: () => {} } };

describe("Pi MCP extension (Atum Work)", () => {
  it("deduplicates callable Work MCP aliases without declaring them twice", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      activatesOnRegistration: true,
      workPresentation: true,
    });
    const publicPrefix = "mcp__atum-work__";
    const aliasPrefix = "mcp__atum_work__";
    const canonicalNames = [
      "orchestrator_capabilities",
      "delegate_task",
      "task_status",
      "preview_snapshot",
    ].map((name) => aliasPrefix + name);
    const unreachableCanonicalNames = async () => {
      const unreachable: string[] = [];
      for (const name of canonicalNames) {
        const result = await bridge.callModelTool(name, {});
        if (result.isError === true) unreachable.push(name);
      }
      return unreachable;
    };
    const declaredCanonicalNames = () =>
      bridge.declaredTools().filter((name) => name.startsWith(aliasPrefix));
    const event = { systemPrompt: "" };

    await bridge.handlers.get("session_start")!(event, discoveryContext);
    assert.deepEqual(
      await unreachableCanonicalNames(),
      [],
      "model calls to these names fail with Tool not found after session start",
    );
    assert.deepEqual(declaredCanonicalNames(), [], "declared twice after session start");
    assert.deepEqual(bridge.requests.at(-1)?.params, { name: "preview_snapshot", arguments: {} });

    bridge.restoreActiveTools([
      "read",
      publicPrefix + "orchestrator_capabilities",
      publicPrefix + "delegate_task",
      publicPrefix + "task_status",
    ]);
    await bridge.handlers.get("session_tree")!(event, discoveryContext);
    assert.deepEqual(
      await unreachableCanonicalNames(),
      [],
      "model calls to these names fail with Tool not found after an older tree loadout",
    );
    assert.deepEqual(declaredCanonicalNames(), [], "declared twice after an older tree loadout");
    assert.isFalse(
      bridge.callableTools().some((name) => name.startsWith(aliasPrefix)),
      "aliases duplicate the codemode catalog",
    );

    const requestCount = bridge.requests.length;
    bridge.restoreActiveTools(
      bridge.getActiveTools().filter((name) => name !== publicPrefix + "delegate_task"),
    );
    const late = await bridge.callModelTool(aliasPrefix + "delegate_task", {});
    assert.isTrue(late.isError, "an alias runs after its public tool was switched off");
    assert.equal(bridge.requests.length, requestCount);

    bridge.restoreActiveTools(["read", publicPrefix + "task_status"]);
    await bridge.handlers.get("session_tree")!(event, discoveryContext);
    assert.deepEqual(
      await unreachableCanonicalNames(),
      [aliasPrefix + "orchestrator_capabilities", aliasPrefix + "delegate_task"],
      "an alias stays callable while its direct public tool is off",
    );
  });

  it("keeps configured agent instructions stable in Pi's native system prompt", async () => {
    const bridge = await loadMcpBridge({ agentInstructions: "Atum orientation" });
    const hook = bridge.handlers.get("before_agent_start")!;
    const first = await hook({ systemPrompt: "base" }, { ui: { notify: assert.fail } });
    const next = await hook({ systemPrompt: "base" }, { ui: { notify: assert.fail } });
    assert.include(first!.systemPrompt, "Atum orientation");
    assert.deepEqual(first, next);
  });

  it("omits Git and PR linking instructions in Pi for non-Git Work while preserving them in Git Work and Code", async () => {
    const nonGitWork = await loadMcpBridge({ workPresentation: true, nonGitWork: true });
    const nonGitSections: Record<string, string> = {};
    await nonGitWork.handlers.get("before_agent_start")!(
      { systemPrompt: "base", systemPromptOptions: { sections: nonGitSections } },
      { ui: { notify: assert.fail } },
    );
    assert.include(
      nonGitSections.atum_work_orchestration,
      "## Atum Work orientation & orchestration",
    );
    assert.notInclude(nonGitSections.atum_work_orchestration, "<pull_request_linking>");
    assert.notInclude(nonGitSections.atum_work_orchestration, 'isolation:"worktree"');

    const gitWork = await loadMcpBridge({ workPresentation: true, nonGitWork: false });
    const gitSections: Record<string, string> = {};
    await gitWork.handlers.get("before_agent_start")!(
      { systemPrompt: "base", systemPromptOptions: { sections: gitSections } },
      { ui: { notify: assert.fail } },
    );
    assert.include(gitSections.atum_work_orchestration, "## Atum Work orientation & orchestration");
    assert.include(gitSections.atum_work_orchestration, PULL_REQUEST_LINKING_INSTRUCTIONS);
    assert.include(gitSections.atum_work_orchestration, 'isolation:"worktree"');
  });
});
