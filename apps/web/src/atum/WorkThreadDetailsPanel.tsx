import type {
  EditorId,
  EnvironmentId,
  ResolvedKeybindingsConfig,
  ThreadId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { SlidersHorizontalIcon } from "lucide-react";
import { useState, type ComponentProps } from "react";
import type { DraftId } from "../composerDraftStore";
import { useClientSettings } from "../hooks/useSettings";
import { shortcutLabelForCommand } from "../keybindings";
import { cn } from "../lib/utils";
import { OpenInPicker } from "../components/chat/OpenInPicker";
import { ThreadAutomationsPanel } from "../components/chat/ThreadAutomationsPanel";
import { ThreadDetailsCard } from "../components/chat/ThreadDetailsCard";
import { ThreadDetailsControl } from "../components/chat/ThreadDetailsControl";
import { ThreadDetailsItemsMenuItems } from "../components/chat/ThreadDetailsItemsMenu";
import { ThreadDetailsSection } from "../components/chat/ThreadDetailsSection";
import {
  ThreadDetailsContext,
  ThreadDetailsUsage,
  type ThreadDetailsUsageInput,
} from "../components/chat/ThreadDetailsUsage";
import { ThreadRelationshipsPanel } from "../components/chat/ThreadRelationshipsControl";
import { resolveThreadDetailsVisibility } from "../components/chat/threadDetailsItems";
import { WORK_THREAD_DETAILS_ITEMS } from "./workThreadDetails";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "../components/chat/threadDetailsPanelStyles";
import { Menu, MenuPopup } from "../components/ui/menu";

interface WorkThreadDetailsPanelProps extends Pick<
  ComponentProps<typeof ThreadDetailsCard>,
  "anchor" | "handle"
> {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  draftId?: DraftId;
  usage: ThreadDetailsUsageInput;
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  showOpenInPicker: boolean;
  openInShortcutEnabled: boolean;
  /** The thread's folder; null until it has one. */
  openInCwd: string | null;
}

/**
 * Work mode's Summary card: Code's thread details without what belongs to code (environment and
 * worktree, scripts, branch, Git, changes, servers). It stays on screen like Code's, so a plain
 * chat still shows its folder and the model running it.
 */
export function WorkThreadDetailsPanel(props: WorkThreadDetailsPanelProps) {
  const visible = useClientSettings(resolveThreadDetailsVisibility);
  const gt = useGT();
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);

  return (
    <ThreadDetailsCard
      threadRef={{ environmentId: props.environmentId, threadId: props.threadId }}
      anchor={props.anchor}
      handle={props.handle}
      contentKey={`work:${WORK_THREAD_DETAILS_ITEMS.filter((item) => visible[item.id])
        .map((item) => item.id)
        .join(",")}`}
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
      {(density) => {
        const showOpenIn =
          density !== "essential" &&
          visible.openIn &&
          props.showOpenInPicker &&
          props.openInCwd !== null;
        return (
          <>
            <div className="group/details-items">
              {showOpenIn ? (
                <ThreadDetailsSection
                  headingId="work-thread-details-workspace-heading"
                  title={gt`Workspace`}
                  separated={false}
                  showHeading={false}
                >
                  <div className="flex flex-col">
                    <OpenInPicker
                      openFavoriteEditorShortcutLabel={shortcutLabelForCommand(
                        props.keybindings,
                        "editor.openFavorite",
                      )}
                      environmentId={props.environmentId}
                      availableEditors={props.availableEditors}
                      openInCwd={props.openInCwd}
                      enableShortcut={props.openInShortcutEnabled}
                      displayMode="panel"
                    />
                  </div>
                </ThreadDetailsSection>
              ) : null}

              {!props.draftId && (visible.lineage || visible.sideChats) ? (
                <ThreadRelationshipsPanel
                  environmentId={props.environmentId}
                  threadId={props.threadId}
                  presentation="work"
                  showLineage={visible.lineage}
                  showSideChats={visible.sideChats}
                />
              ) : null}

              {!props.draftId && visible.automations ? (
                <ThreadAutomationsPanel
                  environmentId={props.environmentId}
                  threadId={props.threadId}
                />
              ) : null}

              {visible.usage ? (
                <ThreadDetailsUsage
                  environmentId={props.environmentId}
                  cwd={props.openInCwd}
                  {...props.usage}
                />
              ) : null}

              {visible.context && props.usage.contextWindow ? (
                <ThreadDetailsContext usage={props.usage.contextWindow} />
              ) : null}

              {/* Shown only when no section above has content, so an emptied card can be refilled. */}
              <div
                data-thread-details-empty-hint
                className="p-2 group-has-[>section>:last-child:not(:empty)]/details-items:hidden"
              >
                <ThreadDetailsControl
                  size="xs"
                  variant="ghost"
                  part="row"
                  panel
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    setMenuPosition({ x: rect.left, y: rect.bottom });
                  }}
                >
                  <SlidersHorizontalIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
                  <span className={cn("ml-0.5", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
                    <T>Choose what to show</T>
                  </span>
                </ThreadDetailsControl>
              </div>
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
        );
      }}
    </ThreadDetailsCard>
  );
}
