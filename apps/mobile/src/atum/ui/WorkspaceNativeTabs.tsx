// Tier 1 wrapper for `features/layout/workspace/WorkspaceNativeTabs`: T3's single workspace host, and
// the one place inside both `WorkspaceTabsContext` and the adaptive layout. The host's search field
// and `+` menu are bound beside it (REQ-WORK-NATIVE-CHROME-NORMALIZATION-01).
import type { ComponentProps } from "react";

import { WorkspaceNativeTabs as UpstreamNativeTabs } from "../../features/layout/workspace/WorkspaceNativeTabs.ios";
import { AtumRootChromeBinding } from "./RootChromeBinding";

export function WorkspaceNativeTabs(props: ComponentProps<typeof UpstreamNativeTabs>) {
  return (
    <>
      <UpstreamNativeTabs {...props} />
      <AtumRootChromeBinding />
    </>
  );
}
