import { T } from "gt-react";
import type { ComponentProps } from "react";

import { LinkAccessPicker as UpstreamLinkAccessPicker } from "../../components/settings/LinkAccessPicker";

export function LinkAccessPicker(props: ComponentProps<typeof UpstreamLinkAccessPicker>) {
  return (
    <div className="space-y-1.5">
      <UpstreamLinkAccessPicker {...props} />
      {props.value !== "read-only" ? (
        <p className="text-xs text-muted-foreground">
          <T>
            If the linked machine runs Atum Work, its threads may read the owner's connected Google
            account and Atum chats.
          </T>
        </p>
      ) : null}
    </div>
  );
}
