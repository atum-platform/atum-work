import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState, type ComponentProps } from "react";
import type { DraftId } from "../composerDraftStore";
import { useClientSettings } from "../hooks/useSettings";
import { ThreadAutomationsPanel } from "../components/chat/ThreadAutomationsPanel";
import { ThreadDetailsCard } from "../components/chat/ThreadDetailsCard";
import { ThreadDetailsItemsMenuItems } from "../components/chat/ThreadDetailsItemsMenu";
import {
  ThreadDetailsContext,
  ThreadDetailsUsage,
  type ThreadDetailsUsageInput,
} from "../components/chat/ThreadDetailsUsage";
import { ThreadRelationshipsPanel } from "../components/chat/ThreadRelationshipsControl";
import {
  resolveThreadDetailsVisibility,
  WORK_THREAD_DETAILS_ITEMS,
} from "../components/chat/threadDetailsItems";
import { Menu, MenuPopup } from "../components/ui/menu";

interface WorkThreadDetailsPanelProps extends Pick<
  ComponentProps<typeof ThreadDetailsCard>,
  "anchor" | "handle"
> {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  draftId?: DraftId;
  usage: ThreadDetailsUsageInput;
}

export function WorkThreadDetailsPanel(props: WorkThreadDetailsPanelProps) {
  const visible = useClientSettings(resolveThreadDetailsVisibility);
  const gt = useGT();
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);

  return (
    <ThreadDetailsCard
      threadRef={{ environmentId: props.environmentId, threadId: props.threadId }}
      anchor={props.anchor}
      handle={props.handle}
      hideWhenEmpty
      contentKey={`work:${visible.usage ? "u" : ""}:${visible.context ? "c" : ""}`}
      onContextMenu={(event) => {
        // Popups the card opens bubble here through React; they, fields, links, and selected text
        // keep their own menus.
        const target = event.target;
        const selection = window.getSelection();
        if (
          !(target instanceof Element) ||
          !event.currentTarget.contains(target) ||
          target.closest("input, textarea, [contenteditable], a[href]") ||
          (selection &&
            !selection.isCollapsed &&
            (event.currentTarget.contains(selection.anchorNode) ||
              event.currentTarget.contains(selection.focusNode)))
        )
          return;
        event.preventDefault();
        setMenuPosition({ x: event.clientX, y: event.clientY });
      }}
    >
      {() => (
        <>
          <div className="group/details-items">
            {!props.draftId ? (
              <ThreadRelationshipsPanel
                environmentId={props.environmentId}
                threadId={props.threadId}
                presentation="work"
                showLineage
                showSideChats
              />
            ) : null}

            {!props.draftId ? (
              <ThreadAutomationsPanel
                environmentId={props.environmentId}
                threadId={props.threadId}
              />
            ) : null}

            {visible.usage ? <ThreadDetailsUsage {...props.usage} /> : null}

            {visible.context && props.usage.contextWindow ? (
              <ThreadDetailsContext usage={props.usage.contextWindow} />
            ) : null}

            <p
              data-thread-details-empty-hint
              className="px-2 py-1.5 text-xs text-muted-foreground group-has-[>section>:last-child:not(:empty)]/details-items:hidden"
            >
              {gt("Helper models this chat brings in will appear here.")}
            </p>
          </div>

          <Menu
            open={menuPosition !== null}
            onOpenChange={(open) => !open && setMenuPosition(null)}
          >
            <MenuPopup
              anchor={
                menuPosition
                  ? {
                      getBoundingClientRect: () =>
                        new DOMRect(menuPosition.x, menuPosition.y, 0, 0),
                    }
                  : undefined
              }
              align="start"
              side="bottom"
            >
              <ThreadDetailsItemsMenuItems items={WORK_THREAD_DETAILS_ITEMS} />
            </MenuPopup>
          </Menu>
        </>
      )}
    </ThreadDetailsCard>
  );
}
