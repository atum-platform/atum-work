import type { AcpRegistrySettings } from "../settings.ts";

// AcpRegistrySupport.validateLocalExecutable refuses .cmd/.bat on Windows, so only native
// executables are launchable.
const COMMAND_CODE_EXECUTABLES = /^(?:cmdc|command-code|commandcode)(?:\.exe)?$/iu;
const COMMAND_CODE_ENTRY_POINTS = [
  /(?:^|[\\/])node_modules[\\/]command-code[\\/]/iu,
  /(?:^|[\\/])command-code[\\/]dist[\\/](?:index|cli)\.mjs$/iu,
];
const HERMES_ACP_EXECUTABLES = /^hermes-acp(?:\.exe)?$/iu;
const HERMES_ACP_MODULES = /^(?:-m)?acp_adapter\.(?:entry|managed|server|gateway_server)$/u;

/**
 * Agents that take T3's MCP endpoint over ACP HTTP:
 * - Command Code cannot start the stdio bridge on Windows, where it spawns MCP commands through
 *   cmd.exe and the unquoted executable path splits at the space.
 * - Hermes ACP natively consumes HTTP MCP servers (`McpServerHttp` `{ url, headers }`) directly.
 */
export function prefersHttpMcpTransport(settings: AcpRegistrySettings): boolean {
  if (settings.source !== "local") {
    return false;
  }
  const executable = settings.commandPath.split(/[\\/]/u).pop() ?? "";
  return (
    COMMAND_CODE_EXECUTABLES.test(executable) ||
    HERMES_ACP_EXECUTABLES.test(executable) ||
    settings.commandArgs.some(
      (argument) =>
        HERMES_ACP_MODULES.test(argument) ||
        COMMAND_CODE_ENTRY_POINTS.some((pattern) => pattern.test(argument)),
    )
  );
}
