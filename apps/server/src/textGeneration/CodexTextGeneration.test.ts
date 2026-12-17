import {
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  ProjectId,
  ProviderDriverKind,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { createModelSelection } from "@t3tools/shared/model";
import { expect } from "vite-plus/test";

import { CodexSettings, ProviderInstanceId } from "@t3tools/contracts";

import * as ServerConfig from "../config.ts";
import { makeProcessProbe, processProbeSource } from "../testUtils/processProbe.ts";
import * as TextGeneration from "./TextGeneration.ts";
import * as TextGenerators from "./TextGenerators.ts";
import { makeCodexTextGeneration } from "./CodexTextGeneration.ts";
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";
const decodeCodexSettings = Schema.decodeSync(CodexSettings);

const DEFAULT_TEST_MODEL_SELECTION = createModelSelection(
  ProviderInstanceId.make("codex"),
  "gpt-5.4-mini",
);

const layerCodexTextGenerationTest = ServerConfig.ServerConfig.layerTest(process.cwd(), {
  prefix: "t3code-codex-text-generation-test-",
}).pipe(Layer.provideMerge(NodeServices.layer));

interface FakeCodexInput {
  output: string;
  lifecycle?: { port: number; command: "exec" | "mcp list" };
  exitCode?: number;
  stderr?: string;
  requireImage?: boolean;
  requireServiceTier?: string;
  requireReasoningEffort?: string;
  forbidReasoningEffort?: boolean;
  requireArg?: string;
  forbidArg?: string;
  stdinMustContain?: string;
  stdinMustNotContain?: string;
  mcpServers?: ReadonlyArray<{ name: string; enabled: boolean }> | number;
  requiredCwd?: string;
  requireInstructions?: string;
  requireMcpServersOff?: ReadonlyArray<string>;
  requireOriginator?: string;
  requireCanonicalOutputPath?: boolean;
  requireDaybreakOff?: boolean;
  cliProbeVersion?: string | null | undefined;
}

function makeFakeCodexBinary(dir: string, input: FakeCodexInput) {
  const check = JSON.stringify({
    requireImage: input.requireImage ?? false,
    requireServiceTier: input.requireServiceTier ?? null,
    requireReasoningEffort: input.requireReasoningEffort ?? null,
    forbidReasoningEffort: input.forbidReasoningEffort ?? false,
    requireArg: input.requireArg ?? null,
    forbidArg: input.forbidArg ?? null,
    stdinMustContain: input.stdinMustContain ?? null,
    stdinMustNotContain: input.stdinMustNotContain ?? null,
    mcpServers: input.mcpServers ?? [],
    requiredCwd: input.requiredCwd ?? null,
    requireInstructions: input.requireInstructions ?? null,
    requireMcpServersOff: input.requireMcpServersOff ?? [],
    requireOriginator: input.requireOriginator ?? null,
    requireCanonicalOutputPath: input.requireCanonicalOutputPath ?? false,
    requireDaybreakOff: input.requireDaybreakOff ?? false,
    cliProbeVersion: input.cliProbeVersion === undefined ? "0.174.0" : input.cliProbeVersion,
    stderr: input.stderr ?? null,
    output: input.output,
    exitCode: input.exitCode ?? 0,
  });
  return Effect.gen(function* () {
    const path = yield* Path.Path;
    return writeFakeCli({
      directory: path.join(dir, "bin"),
      name: "codex",
      source: [
        'import * as NodeFS from "node:fs";',
        `const check = ${check};`,
        "const args = process.argv.slice(2);",
        'if (args.includes("--version")) {',
        '  console.log(check.cliProbeVersion === null ? "unknown" : `codex-cli ${check.cliProbeVersion}`);',
        "  process.exit(0);",
        "}",
        'const isMcpList = args.includes("mcp") && args.includes("list");',
        ...(input.lifecycle === undefined
          ? []
          : [
              `if (isMcpList === ${input.lifecycle.command === "mcp list"}) {`,
              'process.on("SIGTERM", () => {});',
              processProbeSource(input.lifecycle.port),
              "await new Promise(() => {});",
              "}",
            ]),
        "if (isMcpList) {",
        '  if (typeof check.mcpServers === "number") process.exit(check.mcpServers);',
        "  process.stdout.write(JSON.stringify(check.mcpServers));",
        "  process.exit(0);",
        "}",
        'const originalArgs = ` ${args.join(" ")} `;',
        "let outputPath = null;",
        "let seenImage = false;",
        'let seenServiceTier = "";',
        'let seenReasoningEffort = "";',
        "let daybreak = true;",
        'let instructions = "";',
        "for (let index = 0; index < args.length; index += 1) {",
        '  if (args[index] === "--image") {',
        "    index += 1;",
        "    if (args[index]) seenImage = true;",
        '  } else if (args[index] === "--config") {',
        "    index += 1;",
        '    const value = args[index] ?? "";',
        '    if (value.startsWith("daybreak=")) daybreak = JSON.parse(value.slice("daybreak=".length));',
        '    if (value.startsWith("developer_instructions=")) instructions = JSON.parse(value.slice("developer_instructions=".length));',
        '    if (value.startsWith("service_tier=")) seenServiceTier = value;',
        '    if (value.startsWith("model_reasoning_effort=")) seenReasoningEffort = value;',
        '  } else if (args[index] === "--output-last-message") {',
        "    index += 1;",
        "    outputPath = args[index] ?? null;",
        "  }",
        "}",
        "const chunks = [];",
        "for await (const chunk of process.stdin) chunks.push(chunk);",
        'const stdinContent = Buffer.concat(chunks).toString("utf8");',
        "function fail(message, code) {",
        '  process.stderr.write(message + "\\n");',
        "  process.exit(code);",
        "}",
        "// Like Codex: a later mcp_servers={...} override replaces servers earlier -c flags defined.",
        "const servers = new Map();",
        "const offServers = new Set();",
        "for (let index = 0; index < args.length; index += 1) {",
        '  if (args[index] !== "-c" && args[index] !== "--config") continue;',
        '  const value = args[index + 1] ?? "";',
        '  if (value.startsWith("mcp_servers={")) {',
        '    const named = [...value.matchAll(/"([^"]+)"=\\{enabled=false\\}/g)].map((match) => match[1]);',
        "    for (const name of named) offServers.add(name);",
        "    for (const name of [...servers.keys()]) {",
        "      if (named.includes(name)) servers.set(name, false);",
        "      else servers.delete(name);",
        "    }",
        '  } else if (value.startsWith("mcp_servers.")) {',
        '    const [name, key] = value.slice("mcp_servers.".length).split(/[.=]/);',
        "    if (value === `mcp_servers.${name}.enabled=false`) offServers.add(name);",
        "    // An enabled flag alone toggles a server another layer (config.toml) defines.",
        '    if (key === "enabled" && !servers.has(name)) continue;',
        '    servers.set(name, servers.get(name) === true || key === "url" || key === "command");',
        "  }",
        "}",
        "for (const [name, hasTransport] of servers) {",
        '  if (!hasTransport) fail("Error loading config.toml: invalid transport in `mcp_servers." + name + "`", 12);',
        "}",
        "for (const name of check.requireMcpServersOff) {",
        '  if (!offServers.has(name)) fail("MCP server left on: " + name, 13);',
        "}",
        'if (check.requireDaybreakOff && daybreak) fail("Daybreak is unavailable for this model", 15);',
        "if (check.requireOriginator !== null && process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE !== check.requireOriginator) {",
        '  fail("unexpected originator: " + process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE, 14);',
        "}",
        'if (check.requiredCwd !== null && process.cwd() !== check.requiredCwd) fail("cannot inspect checkout", 10);',
        "if (check.requireCanonicalOutputPath && outputPath !== null && NodeFS.realpathSync(outputPath) !== outputPath) {",
        '  fail("output path is not canonical: " + outputPath, 16);',
        "}",
        'if (check.requireInstructions !== null && !instructions.includes(check.requireInstructions)) fail("missing writer task", 11);',
        "if (check.requireArg !== null && !originalArgs.includes(` ${check.requireArg} `)) {",
        '  fail("missing arg: " + check.requireArg, 8);',
        "}",
        "if (check.forbidArg !== null && originalArgs.includes(` ${check.forbidArg} `)) {",
        '  fail("forbidden arg: " + check.forbidArg, 9);',
        "}",
        'if (check.requireImage && !seenImage) fail("missing --image input", 2);',
        "if (",
        "  check.requireServiceTier !== null &&",
        '  seenServiceTier !== `service_tier="${check.requireServiceTier}"`',
        ") {",
        '  fail("unexpected service tier config: " + seenServiceTier, 5);',
        "}",
        "if (",
        "  check.requireReasoningEffort !== null &&",
        '  seenReasoningEffort !== `model_reasoning_effort="${check.requireReasoningEffort}"`',
        ") {",
        '  fail("unexpected reasoning effort config: " + seenReasoningEffort, 6);',
        "}",
        "if (check.forbidReasoningEffort && seenReasoningEffort.length > 0) {",
        '  fail("reasoning effort config should be omitted: " + seenReasoningEffort, 7);',
        "}",
        "if (check.stdinMustContain !== null && !stdinContent.includes(check.stdinMustContain)) {",
        '  fail("stdin missing expected content", 3);',
        "}",
        "if (check.stdinMustNotContain !== null && stdinContent.includes(check.stdinMustNotContain)) {",
        '  fail("stdin contained forbidden content", 4);',
        "}",
        'if (check.stderr !== null) process.stderr.write(check.stderr + "\\n");',
        'if (outputPath !== null) NodeFS.writeFileSync(outputPath, check.output + "\\n");',
        "process.exitCode = check.exitCode;",
        "",
      ].join("\n"),
    });
  });
}

function setTempDirectory(directory: string): () => void {
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = directory;
  return () => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  };
}

function withFakeCodexEnv<A, E, R>(
  input: FakeCodexInput & {
    launchArgs?: string;
    environment?: NodeJS.ProcessEnv;
    models?: ReadonlyArray<string>;
    defaultModel?: string;
    customModels?: ReadonlyArray<string>;
    managedRuntime?: boolean;
    cliVersion?: string | null;
  },
  effectFn: (textGeneration: TextGeneration.TextGeneration["Service"]) => Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-codex-text-" });
    const codexPath = yield* makeFakeCodexBinary(tempDir, input);
    const config = decodeCodexSettings({
      binaryPath: codexPath,
      launchArgs: input.launchArgs,
      customModels: input.customModels,
    });
    const textGeneration = yield* makeCodexTextGeneration(
      config,
      input.environment === undefined ? undefined : { ...process.env, ...input.environment },
      Effect.succeed({
        version: input.cliVersion ?? null,
        models: (input.models ?? []).map((slug) => ({
          slug,
          name: slug,
          isCustom: false,
          ...(slug === input.defaultModel ? { isDefault: true } : {}),
          capabilities: null,
        })),
      }),
      input.managedRuntime
        ? Effect.succeed({
            config,
            environment: input.environment ?? process.env,
            revision: "test",
          })
        : undefined,
    );
    return yield* effectFn(textGeneration);
  }).pipe(Effect.scoped);
}

it.layer(layerCodexTextGenerationTest)("CodexTextGeneration", (it) => {
  it.effect.each(["exec"] as const)(
    "kills a stalled %s CLI when its request is interrupted",
    (command) =>
      Effect.gen(function* () {
        const probe = yield* makeProcessProbe;
        yield* withFakeCodexEnv(
          { output: "", lifecycle: { port: probe.port, command } },
          (textGeneration) =>
            Effect.gen(function* () {
              const fiber = yield* textGeneration
                .generateThreadTitle({
                  cwd: process.cwd(),
                  message: "Name this thread",
                  modelSelection: DEFAULT_TEST_MODEL_SELECTION,
                })
                .pipe(Effect.forkScoped);
              yield* probe.started;

              const interrupted = yield* Fiber.interrupt(fiber).pipe(Effect.forkScoped);
              yield* probe.exited;
              yield* Fiber.join(interrupted);
              const exit = yield* Fiber.await(fiber);
              expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
            }),
        );
      }),
  );

  it.effect.each([
    {
      selectedModel: "gpt-6-luna",
      models: ["gpt-5.6-luna", "gpt-6-astra"],
      defaultModel: "gpt-6-astra",
      expected: "gpt-6-astra",
    },
    { selectedModel: "gpt-6-luna", models: [], expected: "gpt-6-luna" },
  ])(
    "dispatches $expected for $selectedModel from $models",
    ({ selectedModel, models, defaultModel, expected }) =>
      withFakeCodexEnv(
        {
          output: JSON.stringify({ title: "Live title" }),
          models,
          ...(defaultModel ? { defaultModel } : {}),
          requireArg: `--model ${expected}`,
        },
        (textGeneration) =>
          Effect.gen(function* () {
            const result = yield* textGeneration.generateThreadTitle({
              cwd: process.cwd(),
              message: "Describe this change",
              modelSelection: createModelSelection(ProviderInstanceId.make("codex"), selectedModel),
            });
            expect(result.title).toBe("Live title");
          }),
      ),
  );

  it.effect("preserves custom PR instructions while allowing checkout inspection", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({ title: "Remove default shapes", body: "Removes default shapes." }),
        launchArgs: "--config 'developer_instructions=\"Use TEAM: as the PR title prefix\"'",
        requiredCwd: process.cwd(),
        requireInstructions: "Use TEAM: as the PR title prefix",
        forbidArg: "--config features.shell_tool=false",
        mcpServers: [
          { name: "augmenter", enabled: true },
          { name: "my.server", enabled: true },
          { name: "already-off", enabled: false },
        ],
        requireArg:
          'exec --config mcp_servers={"augmenter"={enabled=false},"my.server"={enabled=false}} --config developer_instructions="Use',
      },
      (textGeneration) =>
        Effect.gen(function* () {
          const result = yield* textGeneration.generatePrContent({
            cwd: process.cwd(),
            baseBranch: "main",
            headBranch: "remove-default-shapes",
            commitSummary: "Remove default shapes",
            diffSummary: "shapes.ts | 2 --",
            diffPatch: "-addDefaultShapes();",
            threadContext: "user: in a few minutes PR will be up then $babysit-pr",
            modelSelection: DEFAULT_TEST_MODEL_SELECTION,
          });
          expect(result.title).toBe("Remove default shapes");
        }),
    ),
  );

  it.effect.each([
    { cliVersion: "0.166.0", expected: true },
    { cliVersion: "0.149.0", expected: false },
  ])(
    "marks text generation threads as not user threads ($cliVersion)",
    ({ cliVersion, expected }) =>
      withFakeCodexEnv(
        {
          output: JSON.stringify({ title: "Remove default shapes" }),
          cliVersion,
          ...(expected
            ? { requireArg: "--thread-source thread_title" }
            : { forbidArg: "--thread-source" }),
        },
        (textGeneration) =>
          Effect.gen(function* () {
            const result = yield* textGeneration.generateThreadTitle({
              cwd: process.cwd(),
              message: "Remove default shapes from characters",
              modelSelection: DEFAULT_TEST_MODEL_SELECTION,
            });
            expect(result.title).toBe("Remove default shapes");
          }),
      ),
  );

  it.effect("does not generate when Codex cannot list its MCP servers", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({ branch: "remove-default-shapes" }),
        mcpServers: 2,
      },
      (textGeneration) =>
        Effect.gen(function* () {
          const error = yield* textGeneration
            .generateBranchName({
              cwd: process.cwd(),
              message: "Remove default shapes from characters",
              modelSelection: DEFAULT_TEST_MODEL_SELECTION,
            })
            .pipe(Effect.flip);
          expect(error.detail).toContain("could not list its MCP servers");
        }),
    ),
  );

  it.effect("keeps user hooks off over launch args that turn them on", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({ title: "Hookless title" }),
        launchArgs: "--config features.hooks=true --enable hooks",
        requireArg: "--config features.codex_hooks=false --config features.hooks=false",
        forbidArg: "--enable",
      },
      (textGeneration) =>
        Effect.gen(function* () {
          const result = yield* textGeneration.generateThreadTitle({
            cwd: process.cwd(),
            message: "Describe this change",
            modelSelection: DEFAULT_TEST_MODEL_SELECTION,
          });
          expect(result.title).toBe("Hookless title");
        }),
    ),
  );

  it.effect.each([
    { cliVersion: null, strict: false, expected: true },
    { cliVersion: "0.174.0", cliProbeVersion: "0.160.0", strict: true, expected: false },
    { cliVersion: "0.161.0", cliProbeVersion: "0.161.0", strict: true, expected: true },
    { cliVersion: "0.174.0", cliProbeVersion: null, strict: true, expected: false },
  ])("turns off inherited Daybreak when the CLI accepts it ($cliVersion, strict=$strict)", (row) =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({ title: "Background title" }),
        cliVersion: row.cliVersion,
        cliProbeVersion: row.cliProbeVersion,
        launchArgs: `${row.strict ? "--strict-config " : ""}${row.expected ? "--config daybreak=true" : ""}`,
        requireDaybreakOff: row.expected,
        ...(row.expected ? {} : { forbidArg: "--config daybreak=false" }),
      },
      (textGeneration) =>
        Effect.gen(function* () {
          const result = yield* textGeneration.generateThreadTitle({
            cwd: process.cwd(),
            message: "Describe this change",
            modelSelection: DEFAULT_TEST_MODEL_SELECTION,
          });
          expect(result.title).toBe("Background title");
        }),
    ),
  );

  it.effect("passes exec-safe launch args into codex exec", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({
          subject: "Add important change",
          body: "",
        }),
        launchArgs: "--strict-config --oss --local-provider ollama --listen off",
        requireArg: "--strict-config --oss --local-provider ollama",
        forbidArg: "--listen",
      },
      (textGeneration) =>
        textGeneration.generateCommitMessage({
          cwd: process.cwd(),
          branch: "feature/codex-effect",
          stagedSummary: "M README.md",
          stagedPatch: "diff --git a/README.md b/README.md",
          modelSelection: DEFAULT_TEST_MODEL_SELECTION,
        }),
    ),
  );

  it.effect("generates branch names even when the ambient scope is already closed", () =>
    withFakeCodexEnv(
      {
        output: JSON.stringify({
          branch: "feat/background-generation",
        }),
      },
      (textGeneration) =>
        Effect.gen(function* () {
          // Background fibers can outlive request scopes; temp files scoped there would be reaped on creation.
          const closedScope = yield* Scope.make();
          yield* Scope.close(closedScope, Exit.void);

          const generated = yield* textGeneration
            .generateBranchName({
              cwd: process.cwd(),
              message: "Please update session handling.",
              modelSelection: DEFAULT_TEST_MODEL_SELECTION,
            })
            .pipe(Effect.provideService(Scope.Scope, closedScope));

          expect(generated.branch).toBe("feat/background-generation");
        }),
    ),
  );

  it.effect("passes Codex a canonical output path when the temp directory is a symlink", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const realTemp = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-codex-real-" });
      const linkParent = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-codex-link-" });
      const linkedTemp = path.join(linkParent, "tmp");
      yield* fs.symlink(realTemp, linkedTemp);
      const restoreTempDirectory = setTempDirectory(linkedTemp);
      yield* Effect.addFinalizer(() => Effect.sync(restoreTempDirectory));
      yield* withFakeCodexEnv(
        {
          output: JSON.stringify({ title: "Canonical title" }),
          requireCanonicalOutputPath: true,
        },
        (textGeneration) =>
          Effect.gen(function* () {
            const result = yield* textGeneration.generateThreadTitle({
              cwd: process.cwd(),
              message: "Describe this change",
              modelSelection: DEFAULT_TEST_MODEL_SELECTION,
            });
            expect(result.title).toBe("Canonical title");
          }),
      );
    }),
  );
});

const PREFLIGHT_PRIMARY_STATES = [
  "ready",
  "pending",
  "exhausted",
  "not installed",
  "not installed, fallback disabled for project",
  "not installed, fallback model cannot generate text",
  "signed out",
  "signed out, fallback failed",
  "cannot generate text",
  "model cannot generate text",
  "disabled",
  "disabled, thread default model cannot generate text",
  "disabled, fallback disabled for project",
] as const;

it.effect.each(PREFLIGHT_PRIMARY_STATES)("text generation preflight: %s", (primaryState) =>
  Effect.gen(function* () {
    const primary = ProviderInstanceId.make("codex");
    const fallback = ProviderInstanceId.make("claude_work");
    const projectId = ProjectId.make("project-a");
    const selection = {
      instanceId: primary,
      model: "chat-model",
      options: [{ id: "effort", value: "high" }],
    };
    const threadDefault = {
      instanceId: fallback,
      model: "z-ai/glm-5.3-flash",
      options: [{ id: "thinking", value: false }],
    };
    const calls: ModelSelection[] = [];
    const instances: ProviderInstance[] = [primary, fallback].map((instanceId) => {
      const driver = ProviderDriverKind.make(instanceId === primary ? "codex" : "claudeAgent");
      const snapshot: ServerProvider = {
        instanceId,
        driver,
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        version: null,
        checkedAt: "1970-01-01T00:00:00Z",
        models: [],
        slashCommands: [],
        skills: [],
        ...(primaryState === "pending" && instanceId === primary
          ? { installed: false, status: "warning", auth: { status: "unknown" } }
          : {}),
        ...(primaryState.startsWith("not installed") && instanceId === primary
          ? { installed: false, status: "error", auth: { status: "unknown" } }
          : {}),
        ...(primaryState.startsWith("signed out") && instanceId === primary
          ? { status: "error", auth: { status: "unauthenticated" } }
          : {}),
        ...(primaryState === "signed out, fallback failed" && instanceId === fallback
          ? { status: "error", auth: { status: "unknown" } }
          : {}),
        ...(primaryState === "cannot generate text" && instanceId === primary
          ? { supportsTextGeneration: false }
          : {}),
        ...(primaryState === "model cannot generate text" && instanceId === primary
          ? {
              models: [
                {
                  slug: selection.model,
                  name: selection.model,
                  isCustom: false,
                  supportsTextGeneration: false,
                  capabilities: null,
                },
              ],
            }
          : {}),
        ...((primaryState === "not installed, fallback model cannot generate text" ||
          primaryState === "disabled, thread default model cannot generate text") &&
        instanceId === fallback
          ? {
              models: [
                {
                  slug: threadDefault.model,
                  name: threadDefault.model,
                  isCustom: true,
                  supportsTextGeneration: false,
                  capabilities: null,
                },
                // A listed catalog must serve the driver default for it to be the fallback.
                {
                  slug: DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[
                    ProviderDriverKind.make("claudeAgent")
                  ]!,
                  name: "Claude Haiku",
                  isCustom: false,
                  capabilities: null,
                },
              ],
            }
          : {}),
        ...(primaryState.startsWith("disabled") && instanceId === primary
          ? { enabled: false, status: "disabled" }
          : {}),
        ...(primaryState === "exhausted" && instanceId === primary
          ? {
              usageLimits: {
                checkedAt: "1970-01-01T00:00:00Z",
                windows: [{ id: "session", kind: "session", label: "Session", usedPercent: 100 }],
              },
            }
          : {}),
      };
      return {
        instanceId,
        driverKind: driver,
        continuationIdentity: { driverKind: driver, continuationKey: instanceId },
        displayName: undefined,
        enabled: true,
        snapshot: { getSnapshot: Effect.succeed(snapshot) } as ProviderInstance["snapshot"],
        orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
        textGeneration: TextGeneration.TextGeneration.of({
          generateCommitMessage: () => Effect.die("unused"),
          generatePrContent: () => Effect.die("unused"),
          generateBranchName: () => Effect.die("unused"),
          generateReviewGuide: () => Effect.die("unused"),
          generateTranscriptionPostProcessing: () => Effect.die("unused"),
          generateThreadTitle: (input) =>
            Effect.sync(() => {
              calls.push(input.modelSelection);
              return { title: "Generated title" };
            }),
        }),
      };
    });
    const service = yield* TextGeneration.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
            listInstances: Effect.succeed(instances),
            getInstance: (id) =>
              Effect.succeed(instances.find((instance) => instance.instanceId === id)),
          }),
          ServerSettings.layerTest({
            providerInstances: {
              [fallback]: {
                driver: ProviderDriverKind.make("claudeAgent"),
                config: { customModels: [threadDefault.model] },
              },
            },
            defaultModelSelection: threadDefault,
            ...(primaryState.endsWith("fallback disabled for project")
              ? {
                  projectSettingsOverrides: {
                    [projectId]: { providerInstances: { [fallback]: { enabled: false } } },
                  },
                }
              : {}),
          }),
          Layer.mock(TextGenerators.TextGenerators)({ runner: () => Effect.undefined }),
          Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
            resolveLink: () => Effect.die("unused"),
          }),
          ProviderInstallationGate.layer,
        ),
      ),
    );
    const generated = yield* service
      .generateThreadTitle({
        cwd: "/tmp",
        message: "hello",
        linkedContext: "",
        modelSelection:
          primaryState === "disabled, thread default model cannot generate text"
            ? threadDefault
            : selection,
        projectId,
      })
      .pipe(Effect.exit);
    if (primaryState === "disabled, fallback disabled for project") {
      expect(Exit.isFailure(generated)).toBe(true);
      expect(calls).toEqual([]);
      return;
    }
    expect(generated).toEqual(Exit.succeed({ title: "Generated title" }));
    expect(calls).toEqual([
      primaryState === "ready" ||
      primaryState === "pending" ||
      primaryState === "not installed, fallback disabled for project" ||
      primaryState === "signed out, fallback failed"
        ? selection
        : primaryState === "not installed, fallback model cannot generate text" ||
            primaryState === "disabled, thread default model cannot generate text"
          ? {
              instanceId: fallback,
              model:
                DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[ProviderDriverKind.make("claudeAgent")],
            }
          : threadDefault,
    ]);
  }),
);

it.effect.each(["openrouter", "opencode"] as const)(
  "a review guide aimed at %s falls back to an agent that can read the checkout",
  (writer) =>
    Effect.gen(function* () {
      const claude = ProviderInstanceId.make("claudeAgent");
      const driver = ProviderDriverKind.make("claudeAgent");
      const calls: ModelSelection[] = [];
      const instance = {
        instanceId: claude,
        driverKind: driver,
        continuationIdentity: { driverKind: driver, continuationKey: claude },
        displayName: undefined,
        enabled: true,
        snapshot: {
          getSnapshot: Effect.succeed<ServerProvider>({
            instanceId: claude,
            driver,
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            version: null,
            checkedAt: "1970-01-01T00:00:00Z",
            models: [],
            slashCommands: [],
            skills: [],
          }),
        } as ProviderInstance["snapshot"],
        orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
        investigatesCheckout: true,
        textGeneration: TextGeneration.TextGeneration.of({
          generateCommitMessage: () => Effect.die("unused"),
          generatePrContent: () => Effect.die("unused"),
          generateBranchName: () => Effect.die("unused"),
          generateThreadTitle: () => Effect.die("unused"),
          generateTranscriptionPostProcessing: () => Effect.die("unused"),
          generateReviewGuide: (input) =>
            Effect.sync(() => {
              calls.push(input.modelSelection);
              return {} as TextGeneration.ReviewGuideGenerationResult;
            }),
        }),
      } satisfies ProviderInstance;
      const writerId = ProviderInstanceId.make(writer);
      const openCodeDriver = ProviderDriverKind.make("opencode");
      const openCode = {
        ...instance,
        instanceId: writerId,
        driverKind: openCodeDriver,
        continuationIdentity: { driverKind: openCodeDriver, continuationKey: writerId },
        snapshot: {
          ...instance.snapshot,
          getSnapshot: instance.snapshot.getSnapshot.pipe(
            Effect.map((snapshot) => ({
              ...snapshot,
              instanceId: writerId,
              driver: openCodeDriver,
              supportsTextGeneration: true,
            })),
          ),
        },
        investigatesCheckout: false,
        textGeneration: TextGenerationOperations.fromRunner(
          "OpenCode",
          TextGenerationOperations.withoutInvestigation("OpenCode", () =>
            Effect.die("unexpected text-only request"),
          ),
        ),
      } satisfies ProviderInstance;
      const serviceWith = (instances: ReadonlyArray<ProviderInstance>) =>
        TextGeneration.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
                listInstances: Effect.succeed(instances),
                getInstance: (id) =>
                  Effect.succeed(instances.find((candidate) => candidate.instanceId === id)),
              }),
              ServerSettings.layerTest({}),
              Layer.mock(TextGenerators.TextGenerators)({
                runner: (id) =>
                  Effect.succeed(
                    id === "openrouter"
                      ? () => Effect.die("a text generator cannot investigate")
                      : undefined,
                  ),
              }),
              Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
                resolveLink: () => Effect.die("unused"),
              }),
              ProviderInstallationGate.layer,
            ),
          ),
        );
      const input = {
        cwd: "/tmp",
        projectCwd: "/tmp",
        number: 1,
        title: "Change",
        description: "",
        baseBranch: "main",
        baseCommit: "abc",
        settledReview: "",
        modelSelection: { instanceId: writerId, model: "some/model" },
      };
      const writers = writer === "opencode" ? [openCode] : [];
      yield* (yield* serviceWith([...writers, instance])).generateReviewGuide(input);
      expect(calls.map((selection) => selection.instanceId)).toEqual([claude]);

      // With no agent ready, it says what is missing instead of calling the selected writer.
      const failure = yield* Effect.flip((yield* serviceWith(writers)).generateReviewGuide(input));
      expect(failure.detail).toMatch(
        /^Review guides need a coding agent that can read the checkout/,
      );
    }),
);

it.effect.each([
  { name: "no thread model", threadModel: undefined, expected: "atum/fast-model" },
  { name: "the thread model", threadModel: "atum/lead-model", expected: "atum/lead-model" },
])(
  "titles with an Atum model when OpenCode lists no Big Pickle and Codex is unregistered ($name)",
  ({ threadModel, expected }) =>
    Effect.gen(function* () {
      const opencode = ProviderInstanceId.make("opencode");
      const driver = ProviderDriverKind.make("opencode");
      const calls: ModelSelection[] = [];
      const instance = {
        instanceId: opencode,
        driverKind: driver,
        continuationIdentity: { driverKind: driver, continuationKey: opencode },
        displayName: undefined,
        enabled: true,
        snapshot: {
          getSnapshot: Effect.succeed<ServerProvider>({
            instanceId: opencode,
            driver,
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            version: null,
            checkedAt: "1970-01-01T00:00:00Z",
            // Atum's catalog: no "opencode/big-pickle", and one model that cannot write text.
            models: [
              {
                slug: "atum/image-model",
                name: "Image",
                isCustom: false,
                supportsTextGeneration: false,
                capabilities: null,
              },
              { slug: "atum/fast-model", name: "Fast", isCustom: false, capabilities: null },
              { slug: "atum/lead-model", name: "Lead", isCustom: false, capabilities: null },
            ],
            slashCommands: [],
            skills: [],
          }),
        } as ProviderInstance["snapshot"],
        orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
        textGeneration: TextGeneration.TextGeneration.of({
          generateCommitMessage: () => Effect.die("unused"),
          generatePrContent: () => Effect.die("unused"),
          generateBranchName: () => Effect.die("unused"),
          generateReviewGuide: () => Effect.die("unused"),
          generateTranscriptionPostProcessing: () => Effect.die("unused"),
          generateThreadTitle: (input) =>
            Effect.sync(() => {
              calls.push(input.modelSelection);
              return { title: "Generated title" };
            }),
        }),
      } satisfies ProviderInstance;
      const service = yield* TextGeneration.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
              listInstances: Effect.succeed([instance]),
              getInstance: (id) => Effect.succeed(id === opencode ? instance : undefined),
            }),
            // Atum builds configure the OpenCode instance that serves their models.
            ServerSettings.layerTest({
              providerInstances: { [opencode]: { driver, enabled: true } },
            }),
            Layer.mock(TextGenerators.TextGenerators)({ runner: () => Effect.undefined }),
            Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
              resolveLink: () => Effect.die("unused"),
            }),
            ProviderInstallationGate.layer,
          ),
        ),
      );
      const generated = yield* service.generateThreadTitle({
        cwd: "/tmp",
        message: "Draft a launch plan",
        linkedContext: "",
        // The default title model: a Codex model in a build that registers no Codex instance.
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6-luna" },
        ...(threadModel === undefined
          ? {}
          : { threadModelSelection: { instanceId: opencode, model: threadModel } }),
      });
      expect(generated).toEqual({ title: "Generated title" });
      expect(calls).toEqual([{ instanceId: opencode, model: expected }]);
    }),
);

it.effect(
  "falls back from settings-resolved opencode/big-pickle when OpenCode only serves Atum models",
  () =>
    Effect.gen(function* () {
      const opencode = ProviderInstanceId.make("opencode");
      const driver = ProviderDriverKind.make("opencode");
      const calls: ModelSelection[] = [];
      const instance = {
        instanceId: opencode,
        driverKind: driver,
        continuationIdentity: { driverKind: driver, continuationKey: opencode },
        displayName: undefined,
        enabled: true,
        snapshot: {
          getSnapshot: Effect.succeed<ServerProvider>({
            instanceId: opencode,
            driver,
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            version: null,
            checkedAt: "1970-01-01T00:00:00Z",
            models: [
              {
                slug: "atum/lead-model",
                name: "Atum Lead",
                isCustom: false,
                capabilities: null,
              },
            ],
            slashCommands: [],
            skills: [],
          }),
        } as ProviderInstance["snapshot"],
        orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
        textGeneration: TextGeneration.TextGeneration.of({
          generateCommitMessage: () => Effect.die("unused"),
          generatePrContent: () => Effect.die("unused"),
          generateBranchName: () => Effect.die("unused"),
          generateReviewGuide: () => Effect.die("unused"),
          generateTranscriptionPostProcessing: () => Effect.die("unused"),
          generateThreadTitle: (input) =>
            Effect.sync(() => {
              calls.push(input.modelSelection);
              return { title: "Generated title" };
            }),
        }),
      } satisfies ProviderInstance;
      const settingsLayer = ServerSettings.layerTest({
        providerInstances: {
          [ProviderInstanceId.make("codex")]: {
            driver: ProviderDriverKind.make("codex"),
            enabled: false,
          },
          [ProviderInstanceId.make("claudeAgent")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: false,
          },
          [ProviderInstanceId.make("cursor")]: {
            driver: ProviderDriverKind.make("cursor"),
            enabled: false,
          },
          [ProviderInstanceId.make("grok")]: {
            driver: ProviderDriverKind.make("grok"),
            enabled: false,
          },
          [ProviderInstanceId.make("muse")]: {
            driver: ProviderDriverKind.make("muse"),
            enabled: false,
          },
          [ProviderInstanceId.make("pi")]: {
            driver: ProviderDriverKind.make("pi"),
            enabled: false,
          },
          [ProviderInstanceId.make("antigravity")]: {
            driver: ProviderDriverKind.make("antigravity"),
            enabled: false,
          },
          [opencode]: { driver, enabled: true },
        },
      });
      const resolvedSelection = yield* Effect.flatMap(
        ServerSettings.ServerSettingsService,
        (settings) => settings.getSettings,
      ).pipe(
        Effect.map((settings) => settings.textGenerationModelSelection),
        Effect.provide(settingsLayer),
      );
      expect(resolvedSelection).toEqual({
        instanceId: opencode,
        model: "opencode/big-pickle",
      });
      const service = yield* TextGeneration.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
              listInstances: Effect.succeed([instance]),
              getInstance: (id) => Effect.succeed(id === opencode ? instance : undefined),
            }),
            settingsLayer,
            Layer.mock(TextGenerators.TextGenerators)({ runner: () => Effect.undefined }),
            Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
              resolveLink: () => Effect.die("unused"),
            }),
            ProviderInstallationGate.layer,
          ),
        ),
      );
      const generated = yield* service.generateThreadTitle({
        cwd: "/tmp",
        message: "Draft a launch plan",
        linkedContext: "",
        modelSelection: resolvedSelection,
      });
      expect(generated).toEqual({ title: "Generated title" });
      expect(calls).toEqual([{ instanceId: opencode, model: "atum/lead-model" }]);
    }),
);

it.effect(
  "review-guide fallback checks the snapshot driver rather than a spoofed codex instance id",
  () =>
    Effect.gen(function* () {
      const codexId = ProviderInstanceId.make("codex");
      const opencodeDriver = ProviderDriverKind.make("opencode");
      const calls: ModelSelection[] = [];
      const spoofedInstance = {
        instanceId: codexId,
        driverKind: opencodeDriver,
        continuationIdentity: { driverKind: opencodeDriver, continuationKey: codexId },
        displayName: undefined,
        enabled: true,
        snapshot: {
          getSnapshot: Effect.succeed<ServerProvider>({
            instanceId: codexId,
            driver: opencodeDriver,
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            version: null,
            checkedAt: "1970-01-01T00:00:00Z",
            models: [
              {
                slug: "atum/lead-model",
                name: "Atum Lead",
                isCustom: false,
                capabilities: null,
              },
            ],
            slashCommands: [],
            skills: [],
          }),
        } as ProviderInstance["snapshot"],
        orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
        textGeneration: TextGeneration.TextGeneration.of({
          generateCommitMessage: () => Effect.die("unused"),
          generatePrContent: () => Effect.die("unused"),
          generateBranchName: () => Effect.die("unused"),
          generateThreadTitle: () => Effect.die("unused"),
          generateTranscriptionPostProcessing: () => Effect.die("unused"),
          generateReviewGuide: (input) =>
            Effect.sync(() => {
              calls.push(input.modelSelection);
              return {} as TextGeneration.ReviewGuideGenerationResult;
            }),
        }),
      } satisfies ProviderInstance;
      const service = yield* TextGeneration.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
              listInstances: Effect.succeed([spoofedInstance]),
              getInstance: (id) => Effect.succeed(id === codexId ? spoofedInstance : undefined),
            }),
            ServerSettings.layerTest({
              providerInstances: {
                [codexId]: { driver: opencodeDriver, enabled: true },
              },
            }),
            Layer.mock(TextGenerators.TextGenerators)({
              runner: (id) =>
                Effect.succeed(
                  id === "openrouter"
                    ? () => Effect.die("a text generator cannot investigate")
                    : undefined,
                ),
            }),
            Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
              resolveLink: () => Effect.die("unused"),
            }),
            ProviderInstallationGate.layer,
          ),
        ),
      );
      const failure = yield* Effect.flip(
        service.generateReviewGuide({
          cwd: "/tmp",
          projectCwd: "/tmp",
          number: 1,
          title: "Change",
          description: "",
          baseBranch: "main",
          baseCommit: "abc",
          settledReview: "",
          modelSelection: {
            instanceId: ProviderInstanceId.make("openrouter"),
            model: "some/model",
          },
        }),
      );
      expect(failure.detail).toMatch(
        /^Review guides need a coding agent that can read the checkout/,
      );
      expect(calls).toEqual([]);
    }),
);

it.effect("keeps an advertised catalog alias instead of falling back to another provider", () =>
  Effect.gen(function* () {
    const claude = ProviderInstanceId.make("claudeAgent");
    const claudeDriver = ProviderDriverKind.make("claudeAgent");
    const codex = ProviderInstanceId.make("codex");
    const codexDriver = ProviderDriverKind.make("codex");
    const calls: ModelSelection[] = [];
    const makeInstance = (
      instanceId: ProviderInstanceId,
      driver: ProviderDriverKind,
      models: ServerProvider["models"],
    ) =>
      ({
        instanceId,
        driverKind: driver,
        continuationIdentity: { driverKind: driver, continuationKey: instanceId },
        displayName: undefined,
        enabled: true,
        snapshot: {
          getSnapshot: Effect.succeed<ServerProvider>({
            instanceId,
            driver,
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            version: null,
            checkedAt: "1970-01-01T00:00:00Z",
            models,
            slashCommands: [],
            skills: [],
          }),
        } as ProviderInstance["snapshot"],
        orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
        textGeneration: TextGeneration.TextGeneration.of({
          generateCommitMessage: () => Effect.die("unused"),
          generatePrContent: () => Effect.die("unused"),
          generateBranchName: () => Effect.die("unused"),
          generateReviewGuide: () => Effect.die("unused"),
          generateTranscriptionPostProcessing: () => Effect.die("unused"),
          generateThreadTitle: (input) =>
            Effect.sync(() => {
              calls.push(input.modelSelection);
              return { title: "Generated title" };
            }),
        }),
      }) satisfies ProviderInstance;
    const claudeInstance = makeInstance(claude, claudeDriver, [
      {
        slug: "claude-sonnet-5-5",
        name: "Claude Sonnet 5.5",
        aliases: ["sonnet", "sonnet-5.5", "claude-sonnet-5.5"],
        isCustom: false,
        capabilities: null,
      },
    ]);
    const codexInstance = makeInstance(codex, codexDriver, [
      {
        slug: "gpt-6-luna",
        name: "GPT-6 Luna",
        isCustom: false,
        capabilities: null,
      },
    ]);
    const instances = [claudeInstance, codexInstance];
    const settingsLayer = ServerSettings.layerTest({
      textGenerationModelSelection: { instanceId: claude, model: "sonnet" },
    });
    const resolvedSelection = yield* Effect.flatMap(
      ServerSettings.ServerSettingsService,
      (settings) => settings.getSettings,
    ).pipe(
      Effect.map((settings) => settings.textGenerationModelSelection),
      Effect.provide(settingsLayer),
    );
    expect(resolvedSelection).toMatchObject({ instanceId: claude, model: "sonnet" });
    const service = yield* TextGeneration.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
            listInstances: Effect.succeed(instances),
            getInstance: (id) =>
              Effect.succeed(instances.find((candidate) => candidate.instanceId === id)),
          }),
          settingsLayer,
          Layer.mock(TextGenerators.TextGenerators)({ runner: () => Effect.undefined }),
          Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
            resolveLink: () => Effect.die("unused"),
          }),
          ProviderInstallationGate.layer,
        ),
      ),
    );
    const generated = yield* service.generateThreadTitle({
      cwd: "/tmp",
      message: "Draft a launch plan",
      linkedContext: "",
      modelSelection: resolvedSelection,
    });
    expect(generated).toEqual({ title: "Generated title" });
    expect(calls).toEqual([resolvedSelection]);
  }),
);

it.effect(
  "preserves Codex family-matched slugs instead of falling back to Claude when Codex lists prefixed models",
  () =>
    Effect.gen(function* () {
      const codex = ProviderInstanceId.make("codex");
      const codexDriver = ProviderDriverKind.make("codex");
      const claude = ProviderInstanceId.make("claudeAgent");
      const claudeDriver = ProviderDriverKind.make("claudeAgent");
      const calls: ModelSelection[] = [];
      const makeInstance = (
        instanceId: ProviderInstanceId,
        driver: ProviderDriverKind,
        models: ServerProvider["models"],
      ) =>
        ({
          instanceId,
          driverKind: driver,
          continuationIdentity: { driverKind: driver, continuationKey: instanceId },
          displayName: undefined,
          enabled: true,
          snapshot: {
            getSnapshot: Effect.succeed<ServerProvider>({
              instanceId,
              driver,
              enabled: true,
              installed: true,
              status: "ready",
              auth: { status: "authenticated" },
              version: null,
              checkedAt: "1970-01-01T00:00:00Z",
              models,
              slashCommands: [],
              skills: [],
            }),
          } as ProviderInstance["snapshot"],
          orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
          textGeneration: TextGeneration.TextGeneration.of({
            generateCommitMessage: () => Effect.die("unused"),
            generatePrContent: () => Effect.die("unused"),
            generateBranchName: () => Effect.die("unused"),
            generateReviewGuide: () => Effect.die("unused"),
            generateTranscriptionPostProcessing: () => Effect.die("unused"),
            generateThreadTitle: (input) =>
              Effect.sync(() => {
                calls.push(input.modelSelection);
                return { title: "Generated title" };
              }),
          }),
        }) satisfies ProviderInstance;
      const instances = [
        makeInstance(codex, codexDriver, [
          {
            slug: "openai.gpt-5.6-luna",
            name: "GPT-5.6 Luna",
            isCustom: false,
            capabilities: null,
          },
        ]),
        makeInstance(claude, claudeDriver, [
          {
            slug: "claude-haiku-5-5",
            name: "Claude Haiku 5.5",
            isCustom: false,
            capabilities: null,
          },
        ]),
      ];
      const settingsLayer = ServerSettings.layerTest({
        textGenerationModelSelection: { instanceId: codex, model: "gpt-5.6-luna" },
      });
      const resolvedSelection = yield* Effect.flatMap(
        ServerSettings.ServerSettingsService,
        (settings) => settings.getSettings,
      ).pipe(
        Effect.map((settings) => settings.textGenerationModelSelection),
        Effect.provide(settingsLayer),
      );
      const service = yield* TextGeneration.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
              listInstances: Effect.succeed(instances),
              getInstance: (id) =>
                Effect.succeed(instances.find((candidate) => candidate.instanceId === id)),
            }),
            settingsLayer,
            Layer.mock(TextGenerators.TextGenerators)({ runner: () => Effect.undefined }),
            Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
              resolveLink: () => Effect.die("unused"),
            }),
            ProviderInstallationGate.layer,
          ),
        ),
      );
      const generated = yield* service.generateThreadTitle({
        cwd: "/tmp",
        message: "Draft a launch plan",
        linkedContext: "",
        modelSelection: resolvedSelection,
      });
      expect(generated).toEqual({ title: "Generated title" });
      expect(calls).toEqual([resolvedSelection]);
    }),
);
