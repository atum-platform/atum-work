import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";

import { ATUM_WORK_NON_GIT_ENV } from "./mcpExtensionSource.ts";
import { buildPiRpcLaunch } from "./mcpInjection.ts";

const mcpSession = {
  environmentId: EnvironmentId.make("environment-pi-t3-mcp"),
  threadId: ThreadId.make("thread-pi-t3-mcp"),
  providerSessionId: "mcp-session-pi",
  providerInstanceId: ProviderInstanceId.make("pi"),
  endpoint: "http://127.0.0.1:43123/mcp",
  authorizationHeader: "Bearer secret-pi-token",
  browserToolsAvailable: true,
};

describe("pi non-Git Work env flag", () => {
  it("sets ATUM_WORK_NON_GIT only for non-Git Work sessions and strips stale inherited values", () => {
    const workNonGit = buildPiRpcLaunch({
      launchArgs: [],
      environment: {},
      mcpSession: {
        ...mcpSession,
        endpoint: "http://127.0.0.1:43123/mcp/agent",
        workPresentation: true,
      },
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
      runtimePolicy: { isGitRepository: false },
    });
    assert.equal(workNonGit.env[ATUM_WORK_NON_GIT_ENV], "1");

    const workGit = buildPiRpcLaunch({
      launchArgs: [],
      environment: { [ATUM_WORK_NON_GIT_ENV]: "1" },
      mcpSession: {
        ...mcpSession,
        endpoint: "http://127.0.0.1:43123/mcp/agent",
        workPresentation: true,
      },
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
      runtimePolicy: { isGitRepository: true },
    });
    assert.isUndefined(workGit.env[ATUM_WORK_NON_GIT_ENV]);

    const codeNonGit = buildPiRpcLaunch({
      launchArgs: [],
      environment: { [ATUM_WORK_NON_GIT_ENV]: "1" },
      mcpSession: { ...mcpSession, workPresentation: false },
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
      runtimePolicy: { isGitRepository: false },
    });
    assert.isUndefined(codeNonGit.env[ATUM_WORK_NON_GIT_ENV]);
  });
});
