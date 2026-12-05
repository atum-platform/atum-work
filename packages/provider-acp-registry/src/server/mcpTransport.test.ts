import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { AcpRegistrySettings } from "../settings.ts";
import { prefersHttpMcpTransport } from "./mcpTransport.ts";

const decodeSettings = Schema.decodeSync(AcpRegistrySettings);

const local = (commandPath: string, commandArgs: string[] = []) =>
  decodeSettings({ source: "local", commandPath, commandArgs });

describe("prefersHttpMcpTransport", () => {
  it("uses HTTP for the vendored Command Code launcher", () => {
    expect(
      prefersHttpMcpTransport(
        local("C:\\Users\\me\\.t3\\bin\\cmdcode\\node.exe", [
          "C:\\Users\\me\\.t3\\bin\\cmdcode\\node_modules\\command-code\\dist\\index.mjs",
          "acp",
        ]),
      ),
    ).toBe(true);
    expect(
      prefersHttpMcpTransport(
        local("C:\\tools\\node.exe", ["C:\\src\\command-code\\dist\\cli.mjs", "acp"]),
      ),
    ).toBe(true);
  });

  it("uses HTTP for the global Command Code executable", () => {
    expect(prefersHttpMcpTransport(local("C:\\tools\\cmdc.exe", ["acp"]))).toBe(true);
    expect(prefersHttpMcpTransport(local("/usr/local/bin/cmdc"))).toBe(true);
  });

  it("keeps the stdio bridge for a batch shim T3 refuses to launch", () => {
    expect(prefersHttpMcpTransport(local("C:\\tools\\cmdc.cmd", ["acp"]))).toBe(false);
  });

  it("keeps the stdio bridge for other local agents", () => {
    expect(
      prefersHttpMcpTransport(
        local("C:\\tools\\node.exe", ["C:\\tools\\some-other-agent\\dist\\index.mjs", "acp"]),
      ),
    ).toBe(false);
    expect(prefersHttpMcpTransport(local("C:\\tools\\claude-agent-acp.exe"))).toBe(false);
    expect(prefersHttpMcpTransport(local("C:\\tools\\command-code\\runner.mjs"))).toBe(false);
  });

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
  });

  it("keeps the stdio bridge for registry agents", () => {
    expect(
      prefersHttpMcpTransport(decodeSettings({ source: "registry", agentId: "claude-acp" })),
    ).toBe(false);
  });
});
