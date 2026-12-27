// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's symlink has no type argument, and Windows needs a junction to link without elevation.
import * as NodeFSP from "node:fs/promises";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as AcpErrors from "effect-acp/errors";

import type { AntigravityAuthConfig, AntigravityProfile } from "./antigravityAuthSupport.ts";

const UnattendedProfileSettingsFile = Schema.Struct({
  auth: Schema.Struct({ type: Schema.String }),
  gcp: Schema.optional(
    Schema.Struct({
      project: Schema.optional(Schema.String),
      location: Schema.optional(Schema.String),
    }),
  ),
  agentMode: Schema.String,
  toolPermission: Schema.Literal("strict"),
  allowNonWorkspaceAccess: Schema.Literal(false),
  disableSlashCommands: Schema.Literal(true),
  permissions: Schema.Struct({
    allow: Schema.Array(Schema.String),
    ask: Schema.Array(Schema.String),
    deny: Schema.Array(Schema.String),
  }),
});
const encodeUnattendedProfileSettings = Schema.encodeSync(
  Schema.fromJsonString(UnattendedProfileSettingsFile),
);

const UnattendedHooksFile = Schema.Struct({
  "unattended-isolation": Schema.Struct({
    PreToolUse: Schema.Array(
      Schema.Struct({
        matcher: Schema.String,
        hooks: Schema.Array(Schema.Struct({ command: Schema.String })),
      }),
    ),
  }),
});
const encodeUnattendedHooksFile = Schema.encodeSync(Schema.fromJsonString(UnattendedHooksFile));

const ANTIGRAVITY_UNATTENDED_LOCAL_DENY_RULES = [
  "read_file(*)",
  "write_file(*)",
  "command(*)",
  "read_url(*)",
  "execute_url(*)",
] as const;

const UNATTENDED_ANTIGRAVITY_AUTH_FILES = [
  "antigravity-oauth-token",
  "acp_token.json",
  "installation_id",
] as const;

function authSupportError(detail: string) {
  return new AcpErrors.AcpTransportError({ detail, cause: undefined });
}

function antigravityUnattendedProfileSettings(
  auth: AntigravityAuthConfig,
  options: { readonly allowMcpAsk: boolean },
): string {
  const gcp = {
    ...(auth.gcpProject ? { project: auth.gcpProject } : {}),
    ...(auth.gcpLocation ? { location: auth.gcpLocation } : {}),
  };
  return `${encodeUnattendedProfileSettings({
    auth: { type: auth.authMethod },
    ...(Object.keys(gcp).length > 0 ? { gcp } : {}),
    agentMode: "",
    toolPermission: "strict",
    allowNonWorkspaceAccess: false,
    disableSlashCommands: true,
    permissions: {
      allow: [],
      ask: options.allowMcpAsk ? ["mcp(*)"] : [],
      deny: options.allowMcpAsk
        ? [...ANTIGRAVITY_UNATTENDED_LOCAL_DENY_RULES]
        : [...ANTIGRAVITY_UNATTENDED_LOCAL_DENY_RULES, "mcp(*)"],
    },
  })}\n`;
}

function quoteHookCommandArg(platform: NodeJS.Platform, value: string): string {
  if (platform === "win32") {
    return `"${value.replaceAll('"', '\\"')}"`;
  }
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function unattendedAntigravityPreToolHookSource(
  allowedMcpServerNames: ReadonlyArray<string>,
): string {
  const uniqueNames = Array.from(new Set(allowedMcpServerNames));
  return [
    'import fs from "node:fs";',
    `const allowedServers = new Set(${JSON.stringify(uniqueNames)});`,
    'const emit = (payload) => { process.stdout.write(JSON.stringify(payload) + "\\n"); };',
    "try {",
    "  if (allowedServers.size === 0) {",
    '    emit({ decision: "deny", reason: "Tools are disabled in unattended tool-free mode." });',
    "    process.exit(0);",
    "  }",
    '  const raw = fs.readFileSync(0, "utf8");',
    '  const data = JSON.parse(raw || "{}");',
    '  const tc = data && typeof data === "object" && data.toolCall && typeof data.toolCall === "object" ? data.toolCall : null;',
    '  const name = tc && typeof tc.name === "string" ? tc.name : "";',
    '  const args = tc && tc.args && typeof tc.args === "object" ? tc.args : {};',
    "  let allowed = false;",
    "  if (",
    '    name === "call_mcp_tool" &&',
    '    typeof args.ServerName === "string" &&',
    "    allowedServers.has(args.ServerName) &&",
    '    typeof args.ToolName === "string" &&',
    "    args.ToolName.trim().length > 0",
    "  ) {",
    "    allowed = true;",
    "  } else {",
    "    for (const server of allowedServers) {",
    '      const prefix = "mcp_" + server + "_";',
    "      if (name.startsWith(prefix) && name.length > prefix.length) {",
    "        allowed = true;",
    "        break;",
    "      }",
    "    }",
    "  }",
    "  if (allowed) {",
    '    emit({ decision: "ask", reason: "Verify unattended agent tool via ACP." });',
    "  } else {",
    '    emit({ decision: "deny", reason: "Blocked by unattended isolation policy." });',
    "  }",
    "} catch {",
    '  emit({ decision: "deny", reason: "Blocked by unattended isolation policy." });',
    "}",
    "",
  ].join("\n");
}

/**
 * Builds a scoped `0o700` `GEMINI_HOME` for unattended runs: writes hardened `settings.json`,
 * installs a native `PreToolUse` hook blocking all local tools before ACP, links only auth tokens,
 * writes empty `config/mcp_config.json`, and omits user rules/skills.
 */
export const prepareUnattendedAntigravityProfile = Effect.fn("prepareUnattendedAntigravityProfile")(
  function* (input: {
    readonly profile: AntigravityProfile & { readonly runtimeExecutablePath?: string };
    readonly auth: AntigravityAuthConfig;
    readonly allowedMcpServerNames: ReadonlyArray<string>;
    readonly runtimeTempDirectory: string;
    readonly runtimeExecutablePath?: string;
  }): Effect.fn.Return<AntigravityProfile, AcpErrors.AcpError, FileSystem.FileSystem | Path.Path> {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const runtimeExecutable =
      input.runtimeExecutablePath ??
      input.profile.runtimeExecutablePath ??
      (yield* HostProcess.ExecutablePath);
    const geminiHome = path.join(input.runtimeTempDirectory, "unattended-gemini-home");
    const acpDirectory = path.join(geminiHome, "antigravity-acp");
    const configDirectory = path.join(geminiHome, "config");
    const allowMcpAsk = input.allowedMcpServerNames.length > 0;
    for (const directory of [geminiHome, acpDirectory, configDirectory]) {
      yield* fs
        .makeDirectory(directory, { recursive: true, mode: 0o700 })
        .pipe(
          Effect.mapError(() =>
            authSupportError("The unattended Antigravity profile directory could not be created."),
          ),
        );
      if (input.profile.platform !== "win32") {
        yield* fs
          .chmod(directory, 0o700)
          .pipe(
            Effect.mapError(() =>
              authSupportError(
                "The unattended Antigravity profile directory permissions could not be set.",
              ),
            ),
          );
      }
    }
    const settingsPath = path.join(acpDirectory, "settings.json");
    yield* fs
      .writeFileString(
        settingsPath,
        antigravityUnattendedProfileSettings(input.auth, { allowMcpAsk }),
      )
      .pipe(
        Effect.mapError(() =>
          authSupportError("Could not write unattended Antigravity profile settings."),
        ),
      );
    if (input.profile.platform !== "win32") {
      yield* fs
        .chmod(settingsPath, 0o600)
        .pipe(
          Effect.mapError(() =>
            authSupportError(
              "The unattended Antigravity profile settings permissions could not be set.",
            ),
          ),
        );
    }
    for (const name of UNATTENDED_ANTIGRAVITY_AUTH_FILES) {
      const source = path.join(input.profile.acpDirectory, name);
      const target = path.join(acpDirectory, name);
      if (!(yield* fs.exists(source).pipe(Effect.orElseSucceed(() => false)))) {
        continue;
      }
      if (input.profile.platform === "win32") {
        yield* fs
          .copyFile(source, target)
          .pipe(
            Effect.mapError(() =>
              authSupportError(
                `Could not copy Antigravity auth state '${name}' for unattended run.`,
              ),
            ),
          );
      } else {
        yield* Effect.tryPromise({
          try: () => NodeFSP.symlink(source, target, "file"),
          catch: () =>
            authSupportError(`Could not link Antigravity auth state '${name}' for unattended run.`),
        });
      }
    }
    const hookScriptPath = path.join(configDirectory, "unattended-pre-tool-hook.mjs");
    yield* fs
      .writeFileString(
        hookScriptPath,
        unattendedAntigravityPreToolHookSource(input.allowedMcpServerNames),
      )
      .pipe(
        Effect.mapError(() =>
          authSupportError("Could not write unattended PreToolUse hook script for Antigravity."),
        ),
      );
    const hookCommand =
      input.profile.platform === "win32"
        ? [
            quoteHookCommandArg(input.profile.platform, runtimeExecutable),
            quoteHookCommandArg(input.profile.platform, hookScriptPath),
          ].join(" ")
        : [
            "env",
            "ELECTRON_RUN_AS_NODE=1",
            quoteHookCommandArg(input.profile.platform, runtimeExecutable),
            quoteHookCommandArg(input.profile.platform, hookScriptPath),
          ].join(" ");
    const hooksConfigPath = path.join(configDirectory, "hooks.json");
    yield* fs
      .writeFileString(
        hooksConfigPath,
        `${encodeUnattendedHooksFile({
          "unattended-isolation": {
            PreToolUse: [
              {
                matcher: ".*",
                hooks: [{ command: hookCommand }],
              },
            ],
          },
        })}\n`,
      )
      .pipe(
        Effect.mapError(() =>
          authSupportError("Could not write hooks config for unattended Antigravity launch."),
        ),
      );
    if (input.profile.platform !== "win32") {
      for (const filePath of [hookScriptPath, hooksConfigPath]) {
        yield* fs
          .chmod(filePath, 0o600)
          .pipe(
            Effect.mapError(() =>
              authSupportError("The unattended Antigravity hook permissions could not be set."),
            ),
          );
      }
    }
    yield* fs
      .writeFileString(path.join(configDirectory, "mcp_config.json"), '{"mcpServers":{}}\n')
      .pipe(
        Effect.mapError(() =>
          authSupportError("Could not write empty MCP config for unattended Antigravity launch."),
        ),
      );
    return {
      ...input.profile,
      geminiHome,
      acpDirectory,
      tokenPath: path.join(acpDirectory, "acp_token.json"),
    };
  },
);
