import type { EnvironmentId, ServerConfig, ServerProvider } from "@t3tools/contracts";
import type { ComponentType } from "react";

export interface AgentTerminalSession {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ServerProvider["instanceId"];
  readonly agent: string;
  readonly cwd: string;
  readonly command: string;
  readonly keybindings: ServerConfig["keybindings"];
}

export type AgentInstallTerminalProps = {
  readonly session: AgentTerminalSession;
  readonly openWebLink?: ((url: string) => Promise<void>) | undefined;
  readonly onCommandFinished: () => void;
  readonly onClose: () => void;
};

export function loadAgentInstallTerminal(): Promise<{
  readonly default: ComponentType<AgentInstallTerminalProps>;
}> {
  return import("../../components/onboarding/WelcomePage").then((mod) => ({
    default: (
      mod as unknown as { readonly AgentInstallTerminal: ComponentType<AgentInstallTerminalProps> }
    ).AgentInstallTerminal,
  }));
}
