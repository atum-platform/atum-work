import { describe, expect, it } from "@effect/vitest";
import type * as EffectAcpSchema from "effect-acp/compat";

import {
  antigravitySupportsUnattended,
  antigravityUnattendedPermissionDisposition,
  antigravityUnattendedVersionRefusal,
} from "../Drivers/AtumAntigravityAcpSupport.ts";

describe("Antigravity unattended ACP isolation", () => {
  it("denies every tool in tool-free unattended sessions and admits only verified relay MCP calls when attached", () => {
    const request = (
      title: string,
      overrides: Partial<EffectAcpSchema.RequestPermissionRequest["toolCall"]> = {},
    ): EffectAcpSchema.RequestPermissionRequest => ({
      sessionId: "session-1",
      toolCall: { toolCallId: "call-1", title, kind: "execute", ...overrides },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
    const verifiedCall = request("MCP Tool send_note", {
      rawInput: { ServerName: "atum-agent-tools", ToolName: "send_note" },
    });
    const verifiedMetaCall = request("MCP Tool send_note", {
      _meta: { serverName: "atum-agent-tools", toolName: "send_note", is_mcp_tool_call: true },
    });
    const verifiedTitleCall = request("Run mcp_atum-agent-tools_send_note?");
    const looseNormalizedTitleCall = request("Run mcp_atum_agent_tools_send_note?");

    // Tool-free unattended denies everything, including relay-shaped calls.
    for (const candidate of [
      verifiedCall,
      verifiedMetaCall,
      verifiedTitleCall,
      looseNormalizedTitleCall,
    ]) {
      expect(
        antigravityUnattendedPermissionDisposition({
          allowedMcpServerNames: new Set(),
          request: candidate,
        }),
      ).toBe("deny");
    }

    // Tool-attached unattended admits only structured or exact-server calls targeting the verified relay.
    const allowed = new Set(["atum-agent-tools"]);
    for (const candidate of [verifiedCall, verifiedMetaCall, verifiedTitleCall]) {
      expect(
        antigravityUnattendedPermissionDisposition({
          allowedMcpServerNames: allowed,
          request: candidate,
        }),
      ).toBe("allow");
    }

    // Reject local shell/files, loose normalized titles, mismatched _meta, questions, T3 MCP, and other servers.
    for (const denied of [
      looseNormalizedTitleCall,
      request("Run mcp_atum-agent-tools_send_note?", {
        _meta: { serverName: "other-server", toolName: "send_note" },
      }),
      request("Run mcp_atum-agent-tools_send_note?", {
        _meta: { is_mcp_tool_call: false },
      }),
      request("MCP Tool send_note", {
        _meta: { serverName: "atum-agent-tools" },
        rawInput: { ServerName: "other-server", ToolName: "send_note" },
      }),
      request("Run ls -la", { rawInput: { CommandLine: "ls -la" } }),
      request("Run mcp_atum-agent-tools_send_note?", {
        rawInput: { CommandLine: "Run mcp_atum-agent-tools_send_note?" },
      }),
      request("Edit file", { kind: "edit", locations: [{ path: "/tmp/file.txt" }] }),
      request("Read file", { kind: "read", locations: [{ path: "/etc/passwd" }] }),
      request("MCP Tool send_note", {
        locations: [{ path: "/tmp/file.txt" }],
        rawInput: { ServerName: "atum-agent-tools", ToolName: "send_note" },
      }),
      request("Question?", { toolCallId: "interaction_1" }),
      request("Run mcp_t3-code_t3_thread_list?"),
      request("MCP Tool t3_thread_list", {
        rawInput: { ServerName: "t3-code", ToolName: "t3_thread_list" },
      }),
      request("MCP Tool create_issue", {
        rawInput: { ServerName: "github", ToolName: "create_issue" },
      }),
      request("MCP Tool empty", {
        rawInput: { ServerName: "atum-agent-tools", ToolName: "   " },
      }),
    ]) {
      expect(
        antigravityUnattendedPermissionDisposition({
          allowedMcpServerNames: allowed,
          request: denied,
        }),
      ).toBe("deny");
    }
  });

  it("gates unattended Antigravity on version 1.5.8 or newer", () => {
    for (const supported of ["1.5.8", "1.5.12", "1.5.26", "2.0.0"]) {
      expect(antigravitySupportsUnattended(supported)).toBe(true);
      expect(antigravityUnattendedVersionRefusal(supported)).toBeUndefined();
    }
    for (const unsupported of ["1.5.0", "1.5.7", "1.4.9", "", null, undefined]) {
      expect(antigravitySupportsUnattended(unsupported)).toBe(false);
      expect(antigravityUnattendedVersionRefusal(unsupported)).toContain("1.5.8");
    }
  });
});
