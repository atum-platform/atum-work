import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  FolderPlusIcon,
  GitBranchIcon,
  HistoryIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import {
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { openHostSettings } from "~/atum/hostSettings";
import { isAtumWorkBuild } from "~/atum/surfaceMode";
import { runAtumBandCommand } from "~/atum/workCommands";
import { useWorkLanguage } from "~/atum/workProjects";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { SidebarInput, SidebarMenuButton, useSidebar } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  Menu,
  MenuTrigger,
  MenuPopup,
  MenuItem,
  MenuItemLabel,
  MenuSeparator,
  MenuShortcut,
} from "../ui/menu";
import { useSearchQueryHistoryStore } from "../../searchQueryHistoryStore";
import { isSidebarUtilityPage } from "./mainAppLocation";

export interface SidebarThreadHeaderProps {
  hasProjects: boolean;
  projectScope: ReactNode;
  onNewThread: (event: ReactMouseEvent) => void;
  newThreadDisabled: boolean;
  newThreadShortcutLabel: string | null | undefined;
  newThreadInProjectShortcutLabel: string | null | undefined;
  showNewThreadInProjectHint: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onSearchKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  searchResultCount: number;
  activeSearchResultIndex: number;
  onClearSearch: () => void;
}

export function SidebarThreadHeader({
  hasProjects,
  projectScope,
  onNewThread,
  newThreadDisabled,
  newThreadShortcutLabel,
  newThreadInProjectShortcutLabel,
  showNewThreadInProjectHint,
  searchInputRef,
  searchQuery,
  onSearchQueryChange,
  onSearchKeyDown,
  isSearching,
  searchResultCount,
  activeSearchResultIndex,
  onClearSearch,
}: SidebarThreadHeaderProps) {
  const gt = useGT();
  const showProjectScope = hasProjects;
  const history = useSearchQueryHistoryStore();
  const resultsVisible = isSearching && searchResultCount > 0;
  // Shrinking results can remove the active option; never leave aria-activedescendant pointing at it.
  const activeResultExists = resultsVisible && activeSearchResultIndex < searchResultCount;
  const newThreadLabel = newThreadShortcutLabel
    ? gt`New thread (${{ shortcut: newThreadShortcutLabel }})`
    : gt`New thread`;

  return (
    <div className={cn("flex items-center", isAtumWorkBuild ? "mt-0.5 gap-1.5" : "gap-1")}>
      <div
        className={
          isAtumWorkBuild
            ? ATUM_PANEL_SEARCH_CLASS
            : "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70"
        }
        {...(isAtumWorkBuild ? { "data-atum-panel-search": "" } : {})}
      >
        <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
        <SidebarInput
          ref={searchInputRef}
          nativeInput
          type="search"
          value={searchQuery}
          onChange={(event) => onSearchQueryChange(event.currentTarget.value)}
          onKeyDown={onSearchKeyDown}
          placeholder={gt({ context: "search field placeholder" })`Search`}
          aria-label={gt`Search threads`}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={resultsVisible}
          aria-controls={resultsVisible ? "sidebar-thread-search-results" : undefined}
          aria-activedescendant={
            activeResultExists
              ? `sidebar-thread-search-result-${activeSearchResultIndex}`
              : undefined
          }
          className="min-w-0 flex-1"
        />
        {history.queries.length > 0 ? (
          <Menu>
            <MenuTrigger
              render={
                <Button size="icon-micro" variant="ghost-muted" aria-label={gt`Recent searches`} />
              }
            >
              <HistoryIcon className="size-3" />
            </MenuTrigger>
            <MenuPopup align="end" finalFocus={searchInputRef}>
              {history.queries.map((query) => (
                <MenuItem key={query} onClick={() => onSearchQueryChange(query)}>
                  <MenuItemLabel>{query}</MenuItemLabel>
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem
                onClick={() => {
                  onSearchQueryChange("");
                  history.clear();
                }}
              >
                <MenuItemLabel>{gt`Clear search history`}</MenuItemLabel>
              </MenuItem>
            </MenuPopup>
          </Menu>
        ) : null}
        {isSearching ? (
          <Button
            type="button"
            size="icon-micro"
            variant="ghost-muted"
            className="shrink-0"
            aria-label={gt`Clear thread search`}
            onClick={() => {
              onClearSearch();
              searchInputRef.current?.focus();
            }}
          >
            <XIcon className="size-3" />
          </Button>
        ) : null}
        {isAtumWorkBuild && showProjectScope ? projectScope : null}
      </div>
      <div className={cn("flex shrink-0 items-center", isAtumWorkBuild && "gap-1.5")}>
        {isAtumWorkBuild ? <WorkPreferences /> : showProjectScope ? projectScope : null}
        {isAtumWorkBuild ? (
          <AtumNewMenu
            newThreadShortcutLabel={newThreadShortcutLabel}
            disabled={newThreadDisabled}
          />
        ) : (
          <SidebarHeaderIconButton
            data-sidebar-new-thread=""
            label={gt`New thread`}
            tooltip={
              showNewThreadInProjectHint ? (
                <span className="flex flex-col gap-0.5">
                  <span>{newThreadLabel}</span>
                  <span className="text-muted-foreground">
                    {newThreadInProjectShortcutLabel
                      ? gt`New thread in current project: Shift+click (${{ shortcut: newThreadInProjectShortcutLabel }})`
                      : gt`New thread in current project: Shift+click`}
                  </span>
                </span>
              ) : (
                newThreadLabel
              )
            }
            disabled={newThreadDisabled}
            onClick={onNewThread}
          >
            <SquarePenIcon />
          </SidebarHeaderIconButton>
        )}
      </div>
    </div>
  );
}

function WorkPreferences() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const isUtility = useLocation({ select: (location) => isSidebarUtilityPage(location.pathname) });
  if (isUtility) return null;
  return (
    <SidebarHeaderIconButton
      label={gt`Settings`}
      onClick={() => {
        if (isMobile) setOpenMobile(false);
        void openHostSettings("work").then((opened) => {
          if (!opened) void navigate({ to: "/settings" });
        });
      }}
    >
      <SlidersHorizontalIcon aria-hidden />
    </SidebarHeaderIconButton>
  );
}

const ATUM_PANEL_SEARCH_CLASS =
  "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg bg-sidebar-control-surface px-2.5 text-sm text-sidebar-muted-foreground focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70";

function AtumNewMenu({
  newThreadShortcutLabel,
  disabled,
}: {
  newThreadShortcutLabel: string | null | undefined;
  disabled: boolean;
}) {
  const gt = useGT();
  const work = useWorkLanguage();
  return (
    <Menu>
      <MenuTrigger render={<SidebarHeaderIconButton data-atum-new-menu="" label={gt`New`} />}>
        <PlusIcon />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom">
        <MenuItem disabled={disabled} onClick={() => void runAtumBandCommand("chat.new")}>
          <SquarePenIcon />
          {work ? gt`New session` : gt`New thread`}
          {newThreadShortcutLabel ? <MenuShortcut>{newThreadShortcutLabel}</MenuShortcut> : null}
        </MenuItem>
        {work ? null : (
          <MenuItem disabled={disabled} onClick={() => void runAtumBandCommand("chat.newWorktree")}>
            <GitBranchIcon />
            {gt`New thread in a worktree`}
          </MenuItem>
        )}
        <MenuItem onClick={() => void runAtumBandCommand("project.add")}>
          <FolderPlusIcon />
          {gt`Add project`}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

export function SidebarHeaderIconButton({
  label,
  tooltip = label,
  className,
  children,
  ...rest
}: {
  label: string;
  tooltip?: ReactNode;
  className?: string | undefined;
  children?: ReactNode;
} & Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "children" | "className" | "tooltip" | "isActive" | "aria-label"
>) {
  return (
    <SharedTooltipTrigger
      render={
        isAtumWorkBuild ? (
          <button
            type="button"
            aria-label={label}
            {...(rest as ComponentProps<"button">)}
            className={cn("atum-icon-btn relative size-8 shrink-0 [&>svg]:size-[18px]", className)}
          />
        ) : (
          <SidebarMenuButton
            size="icon"
            type="button"
            aria-label={label}
            {...rest}
            className={cn("relative size-7 shrink-0", className)}
          />
        )
      }
      label={tooltip}
    >
      {children}
      <span
        aria-hidden
        className="pointer-events-none absolute left-1/2 top-1/2 size-[max(100%,3rem)] -translate-1/2 pointer-fine:hidden"
      />
    </SharedTooltipTrigger>
  );
}
