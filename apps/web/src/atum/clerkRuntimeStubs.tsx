import type { EnvironmentId } from "@t3tools/contracts";
import { T } from "gt-react";
import { LogInIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useConnectAuth } from "../cloud/connectAuth";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../components/ui/sidebar";

const CLOSED_ACCOUNT_PAGE: {
  readonly open: ((page?: T3ConnectAccountPageUrl) => void) | null;
  readonly portals: ReactNode;
} = { open: null, portals: null };

const RELOAD_AUTH_PROMPT = {
  openAuthPrompt: () => {
    window.location.reload();
  },
};

// oxlint-disable-next-line t3code/no-hookless-use-function -- Compile-time stub matching upstream Clerk hook name in VITE_ATUM_WORK_BUILD=1; returns a primitive constant.
export const useClerkLoadFailed = (): boolean => false;

export function retryClerkLoad(): void {
  window.location.reload();
}

export const T3_CONNECT_ACCOUNT_PAGES = [] as const;
export type T3ConnectAccountPageUrl = "mobile-clients" | "t3-connect" | "t3-chat";

// oxlint-disable-next-line t3code/no-hookless-use-function -- Compile-time stub matching upstream Clerk hook name in VITE_ATUM_WORK_BUILD=1; returns a module-level stable constant.
export const useT3ConnectAccountPage = () => CLOSED_ACCOUNT_PAGE;

// oxlint-disable-next-line t3code/no-hookless-use-function -- Compile-time stub matching upstream Clerk hook name in VITE_ATUM_WORK_BUILD=1; returns a module-level stable constant.
export const useT3ConnectAuthPrompt = () => RELOAD_AUTH_PROMPT;

export function T3ConnectSidebarAvatar() {
  return null;
}

export function T3ConnectSidebarSignIn() {
  if (!hasCloudPublicConfig()) return null;
  return <ConfiguredAtumSidebarSignIn />;
}

function ConfiguredAtumSidebarSignIn() {
  const { isLoaded, isSignedIn } = useConnectAuth();
  if (!isLoaded || isSignedIn) return null;
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton onClick={() => window.location.reload()}>
          <LogInIcon />
          <span>
            <T>Sign in to Connect</T>
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

export async function suggestAppAccessForRemote(
  _environmentId: EnvironmentId,
  _remoteUrl: string,
): Promise<void> {}

export function SourceControlAppAccessNotice(_props: {
  readonly environmentId: EnvironmentId;
  readonly provider: string | undefined;
  readonly host: string | undefined;
  readonly repository: string;
  readonly className?: string;
}) {
  return null;
}

export function MobileAppSettingsRow() {
  return null;
}
