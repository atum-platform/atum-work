import type { ServerProviderModel } from "@t3tools/contracts";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { unknownRecord } from "@t3tools/provider-acp/server/clientPolicy";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpSchema from "effect-acp/compat";
import type * as EffectAcpErrors from "effect-acp/errors";

import packageJson from "../../../package.json" with { type: "json" };
import {
  makeAntigravityStderrHandler,
  makeAntigravityStdoutTransform,
} from "../antigravityAuthSupport.ts";
import { makeAntigravityProvider } from "../AntigravityProvider.ts";
import {
  antigravityAuthMethodId,
  antigravitySessionMeta,
  type AntigravityAcpRuntimeInput,
} from "../acp/AntigravityAcpSupport.ts";
import {
  compareAntigravityVersions,
  OPEN_MODEL_ACCESS_RELEASE,
  parseAntigravityVersion,
} from "../acp/AntigravityConfig.ts";
import {
  isAntigravityUserInputRequest,
  normalizeAntigravitySessionUpdate,
} from "../acp/AntigravityProtocol.ts";

export interface AtumAntigravityAcpRuntimeInput extends AntigravityAcpRuntimeInput {
  readonly unattended?: true;
}

// `agy acp` 1.5.8 includes MCP server identity in ACP permission prompts and enforces `mcp(...)`
// permission rules for eager MCP tools and subagent browser tools.
const UNATTENDED_MIN_RELEASE = [1, 5, 8] as const;
const ANTIGRAVITY_UNATTENDED_MIN_VERSION = "1.5.8" as const;

export function antigravitySupportsUnattended(version: string | null | undefined): boolean {
  const parsed = parseAntigravityVersion(version);
  return parsed !== undefined && compareAntigravityVersions(parsed, UNATTENDED_MIN_RELEASE) >= 0;
}

export function antigravityUnattendedVersionRefusal(
  version: string | null | undefined,
): string | undefined {
  if (antigravitySupportsUnattended(version)) return undefined;
  const normalized = version?.trim();
  if (normalized) {
    return `Unattended Antigravity launch requires Antigravity ${ANTIGRAVITY_UNATTENDED_MIN_VERSION} or newer (found ${normalized}), because older runtimes omit MCP server identity and ignore eager MCP permission rules.`;
  }
  return `Unattended Antigravity launch requires Antigravity ${ANTIGRAVITY_UNATTENDED_MIN_VERSION} or newer, but the runtime did not report a version.`;
}

/** Older releases offer non-Gemini models only to allowlisted clients such as Zed. */
export function antigravityClientInfo(version: string | null | undefined) {
  const parsed = parseAntigravityVersion(version);
  return parsed !== undefined && compareAntigravityVersions(parsed, OPEN_MODEL_ACCESS_RELEASE) >= 0
    ? { name: "t3-code", title: "Atum Work", version: packageJson.version }
    : { name: "zed", version: "0.0.0" };
}

/**
 * A running thread reports the catalog as that one session sees it (a resumed or just-switched
 * session can list only its own model). That is a view of the account's models, not the account's
 * catalog, so it can add or refresh models but never removes one, and it never moves the default.
 * Only the catalog probe, which has no workspace, replaces the list.
 */
export function mergeAntigravityModels(
  previous: ReadonlyArray<ServerProviderModel>,
  reported: ReadonlyArray<ServerProviderModel>,
): ReadonlyArray<ServerProviderModel> {
  if (previous.length === 0) return reported;
  const keepDefault = previous.some((model) => model.isDefault);
  const adopt = (model: ServerProviderModel, prior?: ServerProviderModel): ServerProviderModel => {
    if (!keepDefault) return model;
    const { isDefault: _isDefault, aliases: _aliases, ...rest } = model;
    return prior?.isDefault
      ? { ...rest, isDefault: true, ...(prior.aliases ? { aliases: prior.aliases } : {}) }
      : rest;
  };
  const latest = new Map(reported.map((model) => [model.slug, model]));
  const known = new Set(previous.map((model) => model.slug));
  return [
    ...previous.map((prior) => {
      const model = latest.get(prior.slug);
      return model ? adopt(model, prior) : prior;
    }),
    ...reported.filter((model) => !known.has(model.slug)).map((model) => adopt(model)),
  ];
}

/**
 * Wraps upstream `makeAntigravityProvider` so thread-scoped `onSessionStarted` /
 * `onConfigOptionsUpdated` calls merge reported models into the known account catalog rather than
 * shrinking it to the single active thread's model, while catalog probes (`cwd === undefined`)
 * replace the catalog authoritatively.
 */
export const makeAtumAntigravityProvider = Effect.fn("makeAtumAntigravityProvider")(function* (
  ...args: Parameters<typeof makeAntigravityProvider>
) {
  const base = yield* makeAntigravityProvider(...args);
  const mergedModels = yield* Ref.make<ReadonlyArray<ServerProviderModel> | null>(null);

  const applyModels = <T extends { readonly models: ReadonlyArray<ServerProviderModel> }>(
    snapshot: T,
  ) =>
    Ref.get(mergedModels).pipe(
      Effect.map((models) => (models === null ? snapshot : { ...snapshot, models })),
    );

  const currentModels = Effect.gen(function* () {
    const existing = yield* Ref.get(mergedModels);
    if (existing !== null) return existing;
    return (yield* base.snapshot.getSnapshot).models;
  });

  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      getSnapshot: base.snapshot.getSnapshot.pipe(Effect.flatMap(applyModels)),
      refresh: base.snapshot.refresh.pipe(Effect.flatMap(applyModels)),
      streamChanges: base.snapshot.streamChanges.pipe(Stream.mapEffect(applyModels)),
    },
    onSignedOut: Ref.set(mergedModels, null).pipe(Effect.andThen(base.onSignedOut)),
    onSessionStarted: Effect.fn("AtumAntigravityProvider.onSessionStarted")(function* (
      started: Parameters<typeof base.onSessionStarted>[0],
      cwd?: string,
      session?: Parameters<typeof base.onSessionStarted>[2],
    ) {
      const previous = yield* currentModels;
      yield* base.onSessionStarted(started, cwd, session);
      if (cwd === undefined) {
        yield* Ref.set(mergedModels, null);
      } else {
        const reported = (yield* base.snapshot.getSnapshot).models;
        yield* Ref.set(mergedModels, mergeAntigravityModels(previous, reported));
      }
    }),
    onConfigOptionsUpdated: Effect.fn("AtumAntigravityProvider.onConfigOptionsUpdated")(function* (
      configOptions: Parameters<typeof base.onConfigOptionsUpdated>[0],
      update?: string | { readonly cwd?: string; readonly fromCatalogProbe?: boolean },
    ) {
      const cwd = typeof update === "string" ? update : update?.cwd;
      const upstreamUpdate =
        typeof update === "object" && update !== null && update.fromCatalogProbe !== undefined
          ? { fromCatalogProbe: update.fromCatalogProbe }
          : undefined;
      const previous = yield* currentModels;
      yield* base.onConfigOptionsUpdated(configOptions, upstreamUpdate);
      if (cwd === undefined) {
        yield* Ref.set(mergedModels, null);
      } else {
        const reported = (yield* base.snapshot.getSnapshot).models;
        yield* Ref.set(mergedModels, mergeAntigravityModels(previous, reported));
      }
    }),
  };
});

export const makeAtumAntigravityAcpRuntime = Effect.fn("makeAtumAntigravityAcpRuntime")(function* (
  input: AtumAntigravityAcpRuntimeInput,
): Effect.fn.Return<
  AcpSessionRuntime.AcpSessionRuntime["Service"],
  EffectAcpErrors.AcpError,
  SecureRandom.SecureRandom | Scope.Scope
> {
  const profileMcpNames = new Set(input.profileMcpNames);
  const withoutProfileMcp = <Options extends AcpSessionRuntime.AcpSessionActivationOptions>(
    options: Options,
  ): Options => {
    const filter = (servers: ReadonlyArray<EffectAcpSchema.McpServer> | undefined) =>
      servers?.filter((server) => !("name" in server && profileMcpNames.has(String(server.name))));
    return {
      ...options,
      ...(options.mcpServers === undefined ? {} : { mcpServers: filter(options.mcpServers) }),
      ...(options.acpMcpServers === undefined
        ? {}
        : { acpMcpServers: filter(options.acpMcpServers) }),
      ...(options.httpMcpServers === undefined
        ? {}
        : { httpMcpServers: filter(options.httpMcpServers) }),
    };
  };
  const hostPlatform = yield* HostProcess.Platform;
  const context = yield* Layer.build(
    AcpSessionRuntime.layer({
      ownDetachedProcessGroup: true,
      ownDescendantProcessGroups: hostPlatform === "linux" || hostPlatform === "darwin",
      processGroupPlatform: hostPlatform,
      ...withoutProfileMcp(input),
      authMethodId: (initializeResult) =>
        antigravityAuthMethodId(input.authMethod ?? "oauth-personal", initializeResult),
      authenticateEagerly: true,
      resumeMethod: "resume",
      cancelBehavior: "wait-for-prompt",
      // agy 1.5.22 advertises no mcpCapabilities but accepts the user's HTTP MCP servers.
      acceptsUnadvertisedHttpMcp: true,
      clientInfo: { name: "t3-code", title: "Atum Work", version: packageJson.version },
      sessionMeta: (initializeResult) =>
        antigravitySessionMeta(
          initializeResult,
          input.sessionSystemPromptAppend,
          input.eagerMcpServers,
        ),
      clientCapabilities: {
        ...input.clientCapabilities,
        // Advertising writes swaps the agent's diff edits for whole-file client_edit_file.
        fs: {
          readTextFile: input.clientFileReads === true,
          writeTextFile: false,
        },
        terminal: false,
      },
      transformStdout: makeAntigravityStdoutTransform(
        input.onAuthorizationUrl ? { onAuthorizationUrl: input.onAuthorizationUrl } : {},
      ),
      onStderr: makeAntigravityStderrHandler(
        input.onAuthorizationUrl ? { onAuthorizationUrl: input.onAuthorizationUrl } : {},
      ),
      transformSessionUpdate: normalizeAntigravitySessionUpdate,
    }).pipe(
      Layer.provide(
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.childProcessSpawner),
      ),
    ),
  );
  const runtime = yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
    Effect.provide(context),
  );
  if (profileMcpNames.size === 0) return runtime;
  return {
    ...runtime,
    newSession: (options) => runtime.newSession(options && withoutProfileMcp(options)),
    loadSession: (sessionId, options) =>
      runtime.loadSession(sessionId, options && withoutProfileMcp(options)),
    resumeSession: (sessionId, options) =>
      runtime.resumeSession(sessionId, options && withoutProfileMcp(options)),
    forkSession: (sessionId, options, meta) =>
      runtime.forkSession(sessionId, options && withoutProfileMcp(options), meta),
  };
});

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

const ANTIGRAVITY_UNATTENDED_DENIED_TOOL_KINDS = new Set([
  "edit",
  "delete",
  "move",
  "read",
  "search",
  "fetch",
]);

function isAntigravityAllowedMcpRequest(
  allowedServerNames: ReadonlySet<string>,
  request: EffectAcpSchema.RequestPermissionRequest,
): boolean {
  if (allowedServerNames.size === 0) return false;
  if (isAntigravityUserInputRequest(request)) return false;
  const toolKind = request.toolCall.kind;
  if (toolKind != null && ANTIGRAVITY_UNATTENDED_DENIED_TOOL_KINDS.has(toolKind)) {
    return false;
  }
  if ((request.toolCall.locations?.length ?? 0) > 0) return false;
  const rawInput = unknownRecord(request.toolCall.rawInput);
  if (
    typeof rawInput?.CommandLine === "string" ||
    typeof rawInput?.command === "string" ||
    typeof rawInput?.command_line === "string" ||
    typeof rawInput?.commandLine === "string"
  ) {
    return false;
  }
  const toolMeta = unknownRecord(request.toolCall._meta);
  if (toolMeta?.is_mcp_tool_call === false) return false;
  const metaServer =
    toolMeta?.serverName ?? toolMeta?.server_name ?? toolMeta?.mcpServer ?? toolMeta?.mcp_server;
  const metaTool =
    toolMeta?.toolName ?? toolMeta?.tool_name ?? toolMeta?.mcpTool ?? toolMeta?.mcp_tool;
  if (metaServer !== undefined) {
    if (typeof metaServer !== "string" || !allowedServerNames.has(metaServer)) {
      return false;
    }
    if (
      rawInput?.ServerName !== undefined &&
      (typeof rawInput.ServerName !== "string" || rawInput.ServerName !== metaServer)
    ) {
      return false;
    }
    const resolvedTool = metaTool ?? rawInput?.ToolName;
    if (resolvedTool !== undefined) {
      return typeof resolvedTool === "string" && resolvedTool.trim().length > 0;
    }
    return true;
  }
  if (rawInput?.ServerName !== undefined) {
    return (
      typeof rawInput.ServerName === "string" &&
      allowedServerNames.has(rawInput.ServerName) &&
      typeof rawInput.ToolName === "string" &&
      rawInput.ToolName.trim().length > 0
    );
  }
  // Eager MCP tools on agy >= 1.5.8 send exact `Run mcp_<server>_<tool>?` without rawInput.ServerName.
  // Require the exact verified server name (no normalized or loose display-title fallback).
  const title = request.toolCall.title?.trim() ?? "";
  for (const serverName of allowedServerNames) {
    const pattern = new RegExp(`^Run mcp_${escapeRegExp(serverName)}_[A-Za-z0-9_.:-]+\\??$`, "u");
    if (pattern.test(title)) {
      return true;
    }
  }
  return false;
}

/**
 * Unattended Antigravity sessions deny all native tools, prompts, and unverified MCP servers.
 * When a verified `unattendedAgentTools` relay is attached, only calls explicitly targeting that
 * server are approved.
 */
export function antigravityUnattendedPermissionDisposition(input: {
  readonly allowedMcpServerNames: ReadonlySet<string>;
  readonly request: EffectAcpSchema.RequestPermissionRequest;
}): "allow" | "deny" {
  return isAntigravityAllowedMcpRequest(input.allowedMcpServerNames, input.request)
    ? "allow"
    : "deny";
}
