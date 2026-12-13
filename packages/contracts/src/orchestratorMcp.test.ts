import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { OrchestratorMcpThreadServers } from "./orchestratorMcp.ts";

describe("orchestrator MCP thread server contracts", () => {
  it("allows a two-hour thread MCP deadline and rejects larger timeouts", () => {
    const decode = Schema.decodeUnknownSync(OrchestratorMcpThreadServers);
    const server = { name: "relay", url: "https://relay.example/mcp", headersRef: "relay" };
    expect(decode([{ ...server, toolTimeoutMs: 7_200_000 }])[0]?.toolTimeoutMs).toBe(7_200_000);
    expect(() => decode([{ ...server, toolTimeoutMs: 7_200_001 }])).toThrow();
  });
});
