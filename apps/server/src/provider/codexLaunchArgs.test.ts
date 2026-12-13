import * as NodeAssert from "node:assert/strict";

import { CodexSettings } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, it } from "vite-plus/test";

import {
  CODEX_UNATTENDED_APP_SERVER_CONFIG,
  codexAppServerArgs,
  codexExecLaunchArgs,
  codexUnattendedAppServerArgs,
  resolveCodexLaunchArgs,
} from "./codexLaunchArgs.ts";

const decodeCodexSettings = Schema.decodeUnknownSync(CodexSettings);

describe("codexAppServerArgs", () => {
  it.each([
    {
      name: "preserves escaped TOML quotes in config values",
      launchArgs: String.raw`--config model=\"gpt-6.1-sol\" --strict-config`,
      version: "0.167.0",
      expected: ["--config", 'model="gpt-6.1-sol"', "--strict-config"],
    },
    {
      name: "lets launch args override the unload delay",
      launchArgs: "-c thread_unload_delay_secs=1800",
      expected: ["-c", "thread_unload_delay_secs=1800"],
    },
    {
      name: "preserves an escaped trailing space in saved launch arguments",
      launchArgs: "--cloud-skills-snapshot /tmp/skills.json\\ ",
      expected: ["--cloud-skills-snapshot", "/tmp/skills.json "],
    },
    {
      name: "drops unescaped Unicode padding around saved launch arguments",
      launchArgs: "\u00a0--strict-config\u00a0",
      version: "0.167.0",
      expected: ["--strict-config"],
    },
    {
      name: "preserves an escaped trailing space in the environment override",
      launchArgs: "--strict-config",
      environment: { T3CODE_CODEX_LAUNCH_ARGS: "--cloud-skills-snapshot skills.json\\ " },
      expected: ["--cloud-skills-snapshot", "skills.json "],
    },
    {
      name: "uses configured arguments when the environment override is blank",
      launchArgs: "--strict-config",
      environment: { T3CODE_CODEX_LAUNCH_ARGS: " \t " },
      version: "0.167.0",
      expected: ["--strict-config"],
    },
  ])("asks Codex to unload unsubscribed threads immediately and $name", (row) => {
    const settings = decodeCodexSettings({ launchArgs: row.launchArgs });
    const launchArgs = resolveCodexLaunchArgs(settings.launchArgs, row.environment ?? {});
    NodeAssert.deepStrictEqual(codexAppServerArgs(launchArgs, row.version), [
      "app-server",
      "-c",
      "thread_unload_delay_secs=0",
      ...row.expected,
    ]);
  });

  it("hardens unattended app-server launches without user launch args", () => {
    const args = codexUnattendedAppServerArgs();
    NodeAssert.equal(args[0], "app-server");
    NodeAssert.ok(args.includes('approval_policy="never"'));
    NodeAssert.ok(args.includes('sandbox_mode="read-only"'));
    NodeAssert.ok(args.includes('web_search="disabled"'));
    NodeAssert.ok(args.includes("features.shell_tool=false"));
    NodeAssert.ok(args.includes("features.unified_exec=false"));
    NodeAssert.ok(args.includes("features.hooks=false"));
    NodeAssert.ok(args.includes("features.codex_hooks=false"));
    NodeAssert.ok(args.includes("features.apps=false"));
    NodeAssert.ok(args.includes("features.plugins=false"));
    NodeAssert.ok(args.includes("features.connectors=false"));
    NodeAssert.equal(args.length, 3 + Object.keys(CODEX_UNATTENDED_APP_SERVER_CONFIG).length * 2);

    const managedArgs = codexUnattendedAppServerArgs(
      '-c \'model_provider="openai_token_sharing"\' -c "features.shell_tool=true"',
    );
    const providerIndex = managedArgs.indexOf('model_provider="openai_token_sharing"');
    const shellOffIndex = managedArgs.lastIndexOf("features.shell_tool=false");
    NodeAssert.ok(providerIndex > 0);
    NodeAssert.ok(shellOffIndex > managedArgs.indexOf("features.shell_tool=true"));
  });
});

describe("codexExecLaunchArgs", () => {
  it("keeps shared codex flags and omits app-server-only flags", () => {
    NodeAssert.deepStrictEqual(
      codexExecLaunchArgs('--strict-config --enable foo --listen off --config model="gpt 5"'),
      ["--strict-config", "--enable", "foo", "--config", "model=gpt 5"],
    );
  });
});
