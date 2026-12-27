import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";

/**
 * Hardened config overrides applied to dedicated unattended Codex app-server processes.
 * Trailing `-c` flags take precedence over `~/.codex/config.toml`; user launch args are omitted
 * so they cannot re-enable local tools, hooks, plugins, or inherited MCP servers.
 */
export const CODEX_UNATTENDED_APP_SERVER_CONFIG: Readonly<Record<string, boolean | string>> = {
  approval_policy: "never",
  sandbox_mode: "read-only",
  web_search: "disabled",
  "tools.update_plan.enabled": false,
  "features.shell_tool": false,
  "features.unified_exec": false,
  "features.view_image": false,
  "features.sleep_tool": false,
  "features.multi_agent": false,
  "features.multi_agent_v2": false,
  "features.apps": false,
  "features.connectors": false,
  "features.plugins": false,
  "features.hooks": false,
  "features.codex_hooks": false,
  "features.memories": false,
  "features.browser_use": false,
  "features.computer_use": false,
  "features.image_generation": false,
  "features.skill_search": false,
  "features.skip_host_skill_discovery": true,
  "sandbox_workspace_write.network_access": false,
};

export const codexUnattendedAppServerArgs = (managedAuthLaunchArgs?: string) => [
  "app-server",
  "-c",
  "thread_unload_delay_secs=0",
  ...(managedAuthLaunchArgs ? tokenizeCliArgs(managedAuthLaunchArgs) : []),
  ...Object.entries(CODEX_UNATTENDED_APP_SERVER_CONFIG).flatMap(([key, value]) => [
    "-c",
    `${key}=${JSON.stringify(value)}`,
  ]),
];
