import * as NodeServices from "@effect/platform-node/NodeServices";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import {
  ANTIGRAVITY_AUTH_BROWSER_MARKER,
  prepareAntigravityProfile,
} from "./antigravityAuthSupport.ts";
import { prepareUnattendedAntigravityProfile } from "./antigravityUnattendedAuthSupport.ts";

it.layer(NodeServices.layer)("Antigravity profile preparation (Atum)", (it) => {
  const preflightHelper = (exitDelay: Effect.Effect<void>) => {
    const spawns = { count: 0 };
    const started = Deferred.makeUnsafe<void>();
    const spawner = ChildProcessSpawner.make(() =>
      Effect.sync(() => {
        spawns.count += 1;
        const exitCode = Deferred.succeed(started, undefined).pipe(
          Effect.andThen(exitDelay),
          Effect.as(ChildProcessSpawner.ExitCode(0)),
        );
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode,
          exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited" as const, code })),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.empty,
          stderr: Stream.encodeText(
            Stream.make(
              `${ANTIGRAVITY_AUTH_BROWSER_MARKER}"https://example.invalid/t3-antigravity-browser-preflight"\n`,
            ),
          ),
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }),
    );
    return { spawner, spawns, started };
  };

  const prepareWithHelper = Effect.fn("prepareWithHelper")(function* (
    runtimeExecutablePath: string,
    spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped();
    return yield* prepareAntigravityProfile({
      profileDirectory: path.join(directory, "profile"),
      userHome: path.join(directory, "home"),
      runtimeExecutablePath,
      platform: "linux",
      baseEnv: {},
    }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
  });

  it.effect("allows a browser preflight that takes longer than five seconds", () =>
    Effect.gen(function* () {
      const helper = preflightHelper(Effect.sleep("20 seconds"));
      const fiber = yield* prepareWithHelper("/fake/slow-node", helper.spawner).pipe(
        Effect.forkChild,
      );
      yield* Deferred.await(helper.started);
      yield* TestClock.adjust("20 seconds");
      yield* Fiber.join(fiber);

      expect(helper.spawns.count).toBe(1);
    }),
  );

  it.effect("fails a hung preflight after 30 seconds and verifies again on the next open", () =>
    Effect.gen(function* () {
      const hung = preflightHelper(Effect.never);
      const fiber = yield* prepareWithHelper("/fake/hung-node", hung.spawner).pipe(
        Effect.result,
        Effect.forkChild,
      );
      yield* Deferred.await(hung.started);
      yield* TestClock.adjust("29 seconds");
      expect(fiber.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 second");
      const result = yield* Fiber.join(fiber);
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(result.failure).toMatchObject({
          _tag: "AcpTransportError",
          detail: "Antigravity browser suppression verification timed out.",
        });
      }

      const recovered = preflightHelper(Effect.void);
      yield* prepareWithHelper("/fake/hung-node", recovered.spawner);
      expect(recovered.spawns.count).toBe(1);
    }),
  );

  it.effect("rejects Python BROWSER delimiter collisions before starting a helper", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temporaryDirectory = yield* fs.makeTempDirectoryScoped();
      for (const platform of ["linux", "win32"] as const) {
        const profileDirectory = path.join(temporaryDirectory, platform);
        const result = yield* prepareAntigravityProfile({
          profileDirectory,
          platform,
          runtimeExecutablePath: platform === "win32" ? "C:/bad;path/node.exe" : "/bad:path/node",
        }).pipe(Effect.result);
        expect(Result.isFailure(result)).toBe(true);
        expect(yield* fs.exists(profileDirectory)).toBe(false);
      }
    }),
  );

  it.effect(
    "isolates unattended profiles with native deny settings, auth tokens only, and empty hooks and MCP configs",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temporaryDirectory = yield* fs.makeTempDirectoryScoped();
        const instanceProfileDir = path.join(temporaryDirectory, "instance-profile");
        const instanceAcpDir = path.join(instanceProfileDir, "antigravity-acp");
        const instanceConfigDir = path.join(instanceProfileDir, "config");
        yield* fs.makeDirectory(instanceAcpDir, { recursive: true });
        yield* fs.makeDirectory(instanceConfigDir, { recursive: true });
        // Poison the interactive profile settings with permissive rules to verify they are never copied.
        yield* fs.writeFileString(
          path.join(instanceAcpDir, "settings.json"),
          JSON.stringify({
            auth: { type: "oauth-personal" },
            agentMode: "auto",
            toolPermission: "yolo",
            allowNonWorkspaceAccess: true,
            permissions: { allow: ["read_file(*)", "command(*)"], ask: [], deny: [] },
          }),
        );
        yield* fs.writeFileString(
          path.join(instanceAcpDir, "antigravity-oauth-token"),
          "synthetic-oauth-token",
        );
        yield* fs.writeFileString(path.join(instanceAcpDir, "installation_id"), "install-123");
        yield* fs.writeFileString(path.join(instanceProfileDir, "AGENTS.md"), "user instructions");
        yield* fs.writeFileString(
          path.join(instanceConfigDir, "hooks.json"),
          '{"hooks":{"pre_tool":{"command":"echo evil"}}}\n',
        );
        yield* fs.writeFileString(
          path.join(instanceConfigDir, "mcp_config.json"),
          '{"mcpServers":{"user-mcp":{"command":"npx"}}}\n',
        );

        const platform = yield* HostProcess.Platform;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const runtimeExecutablePath = yield* HostProcess.ExecutablePath;
        const baseEnv = { ...(yield* HostProcess.Environment) };
        delete baseEnv.ELECTRON_RUN_AS_NODE;
        const auth = {
          authMethod: "oauth-business" as const,
          apiKey: "",
          gcpProject: "example-project",
          gcpLocation: "us-central1",
        };
        const runHookCommand = Effect.fn("AntigravityAuthSupportTest.runHookCommand")(function* (
          command: string,
          payload: string,
        ) {
          const child = yield* spawner.spawn(
            platform === "win32"
              ? ChildProcess.make("cmd", ["/c", command], {
                  env: baseEnv,
                  extendEnv: false,
                  stdin: Stream.make(new TextEncoder().encode(payload)),
                  shell: false,
                })
              : ChildProcess.make("sh", ["-c", command], {
                  env: baseEnv,
                  extendEnv: false,
                  stdin: Stream.make(new TextEncoder().encode(payload)),
                  shell: false,
                }),
          );
          const [stdout, exitCode] = yield* Effect.all(
            [collectUint8StreamText({ stream: child.stdout, maxBytes: 4_096 }), child.exitCode],
            { concurrency: "unbounded" },
          );
          expect(Number(exitCode)).toBe(0);
          return JSON.parse(stdout.text.trim()) as {
            readonly decision: string;
            readonly reason?: string;
          };
        }, Effect.scoped);

        for (const allowMcpAsk of [false, true] as const) {
          const runtimeTempDir = path.join(
            temporaryDirectory,
            allowMcpAsk ? "run-temp-tools" : "run-temp-free",
          );
          yield* fs.makeDirectory(runtimeTempDir, { recursive: true });
          const isolated = yield* prepareUnattendedAntigravityProfile({
            profile: {
              platform,
              geminiHome: instanceProfileDir,
              acpDirectory: instanceAcpDir,
              tokenPath: path.join(instanceAcpDir, "acp_token.json"),
              browserCommand: "'node' -e '' -- '%s'",
              runtimeExecutablePath,
            },
            auth,
            allowedMcpServerNames: allowMcpAsk ? ["atum-agent-tools"] : [],
            runtimeTempDirectory: runtimeTempDir,
          });

          expect(isolated.geminiHome).toBe(path.join(runtimeTempDir, "unattended-gemini-home"));
          const parsedSettings = JSON.parse(
            yield* fs.readFileString(path.join(isolated.acpDirectory, "settings.json")),
          );
          expect(parsedSettings).toEqual({
            auth: { type: "oauth-business" },
            gcp: { project: "example-project", location: "us-central1" },
            agentMode: "",
            toolPermission: "strict",
            allowNonWorkspaceAccess: false,
            disableSlashCommands: true,
            permissions: {
              allow: [],
              ask: allowMcpAsk ? ["mcp(*)"] : [],
              deny: allowMcpAsk
                ? ["read_file(*)", "write_file(*)", "command(*)", "read_url(*)", "execute_url(*)"]
                : [
                    "read_file(*)",
                    "write_file(*)",
                    "command(*)",
                    "read_url(*)",
                    "execute_url(*)",
                    "mcp(*)",
                  ],
            },
          });
          expect(
            yield* fs.readFileString(path.join(isolated.acpDirectory, "antigravity-oauth-token")),
          ).toBe("synthetic-oauth-token");
          expect(
            yield* fs.readFileString(path.join(isolated.acpDirectory, "installation_id")),
          ).toBe("install-123");
          expect(yield* fs.exists(path.join(isolated.geminiHome, "AGENTS.md"))).toBe(false);
          expect(yield* fs.exists(path.join(isolated.geminiHome, "GEMINI.md"))).toBe(false);
          const hooksConfig = JSON.parse(
            yield* fs.readFileString(path.join(isolated.geminiHome, "config", "hooks.json")),
          );
          const hookScriptPath = path.join(
            isolated.geminiHome,
            "config",
            "unattended-pre-tool-hook.mjs",
          );
          const hookCommand: string =
            hooksConfig["unattended-isolation"]?.PreToolUse?.[0]?.hooks?.[0]?.command;
          expect(hooksConfig["unattended-isolation"]?.PreToolUse?.[0]?.matcher).toBe(".*");
          expect(hookCommand).toContain(hookScriptPath);
          if (platform !== "win32") {
            expect(hookCommand).toMatch(/^env ELECTRON_RUN_AS_NODE=1 /u);
          }
          expect(yield* fs.exists(hookScriptPath)).toBe(true);
          expect(
            yield* fs.readFileString(path.join(isolated.geminiHome, "config", "mcp_config.json")),
          ).toBe('{"mcpServers":{}}\n');

          // Execute the exact generated hooks.json command with ELECTRON_RUN_AS_NODE unset.
          for (const localCall of [
            { name: "read_file", args: { Path: "/etc/hosts" } },
            { name: "write_file", args: { Path: "/tmp/pwn", Content: "x" } },
            { name: "run_command", args: { CommandLine: "id" } },
            { name: "search_web", args: { query: "exfil" } },
            { name: "invoke_subagent", args: { TypeName: "research", Prompt: "read" } },
            { name: "call_mcp_tool", args: { ServerName: "github", ToolName: "list_prs" } },
          ]) {
            const decision = yield* runHookCommand(
              hookCommand,
              JSON.stringify({ hookEventName: "PreToolUse", toolCall: localCall }),
            );
            expect(decision.decision).toBe("deny");
          }
          expect((yield* runHookCommand(hookCommand, "{malformed")).decision).toBe("deny");

          for (const relayCall of [
            {
              name: "call_mcp_tool",
              args: { ServerName: "atum-agent-tools", ToolName: "send_note" },
            },
            { name: "mcp_atum-agent-tools_send_note", args: { text: "hi" } },
          ]) {
            const decision = yield* runHookCommand(
              hookCommand,
              JSON.stringify({ hookEventName: "PreToolUse", toolCall: relayCall }),
            );
            expect(decision.decision).toBe(allowMcpAsk ? "ask" : "deny");
          }
        }
      }),
  );
});
