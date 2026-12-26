import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { AcpRegistrySettings } from "../settings.ts";
import { prefersHttpMcpTransport } from "./mcpTransport.ts";

const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
const local = (commandPath: string, commandArgs: string[] = []) =>
  decodeSettings({ source: "local", commandPath, commandArgs });

describe("prefersHttpMcpTransport (Atum Hermes ACP)", () => {
  it("uses HTTP for local Hermes ACP invocations", () => {
    expect(prefersHttpMcpTransport(local("/usr/bin/python3", ["-m", "acp_adapter.entry"]))).toBe(
      true,
    );
    expect(prefersHttpMcpTransport(local("python3", ["-macp_adapter.entry"]))).toBe(true);
    expect(prefersHttpMcpTransport(local("/usr/bin/python3", ["-m", "acp_adapter.managed"]))).toBe(
      true,
    );
    expect(
      prefersHttpMcpTransport(local("/opt/venv/bin/python", ["-m", "acp_adapter.server"])),
    ).toBe(true);
    expect(
      prefersHttpMcpTransport(local("python3", ["-m", "acp_adapter.gateway_server", "--stdio"])),
    ).toBe(true);
    expect(prefersHttpMcpTransport(local("python3", ["-macp_adapter.server"]))).toBe(true);
    expect(prefersHttpMcpTransport(local("/usr/local/bin/hermes-acp"))).toBe(true);
    expect(prefersHttpMcpTransport(local("C:\\tools\\hermes-acp.exe", ["--stdio"]))).toBe(true);
  });

  it("keeps the stdio bridge for non-Hermes modules, batch shims, and registry agents", () => {
    expect(prefersHttpMcpTransport(local("C:\\tools\\hermes-acp.cmd"))).toBe(false);
    expect(prefersHttpMcpTransport(local("/usr/bin/python3", ["-m", "acp_adapter.client"]))).toBe(
      false,
    );
    expect(prefersHttpMcpTransport(local("/usr/bin/python3", ["-m", "other_adapter.server"]))).toBe(
      false,
    );
    expect(prefersHttpMcpTransport(local("/usr/bin/python3", ["--note=acp_adapter.server"]))).toBe(
      false,
    );
    expect(
      prefersHttpMcpTransport(decodeSettings({ source: "registry", agentId: "hermes-acp" })),
    ).toBe(false);
    expect(
      prefersHttpMcpTransport(decodeSettings({ source: "registry", agentId: "claude-acp" })),
    ).toBe(false);
  });
});
