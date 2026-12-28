/**
 * Typed re-exports for chat-surface upstream modules extended by `atumWorkPatchesWave4.mjs`.
 */
import type { RunId, ScopedThreadRef } from "@t3tools/contracts";
import type { AtumSurfaceMode } from "@t3tools/shared/workSettings";
import type { ComponentProps, ComponentType, ReactNode } from "react";

import type { THREAD_DETAILS_ITEMS } from "../../components/chat/threadDetailsItems";
import { ChatComposer as UpstreamChatComposer } from "../../components/chat/ChatComposer";
import { ChatRightPanel as UpstreamChatRightPanel } from "../../components/chat/ChatRightPanel";
import { DraftHeroHeadline as UpstreamDraftHeroHeadline } from "../../components/chat/DraftHeroHeadline";
import { ThreadDetailsItemsMenuItems as UpstreamThreadDetailsItemsMenuItems } from "../../components/chat/ThreadDetailsItemsMenu";
import { ThreadRelationshipsPanel as UpstreamThreadRelationshipsPanel } from "../../components/chat/ThreadRelationshipsControl";
import { ScrollToEndButton as UpstreamScrollToEndButton } from "../../components/chat/TimelineOverlays";
import { useComposerSend as upstreamUseComposerSend } from "../../components/chat/useComposerSend";
import { usePendingThreadRequests as upstreamUsePendingThreadRequests } from "../../components/chat/usePendingThreadRequests";
import {
  RightPanelTabs as UpstreamRightPanelTabs,
  type RightPanelTabsProps as UpstreamRightPanelTabsProps,
} from "../../components/RightPanelTabs";

export type RightPanelTabsProps = UpstreamRightPanelTabsProps & {
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly surfaceMode?: AtumSurfaceMode | undefined;
};
export const RightPanelTabs =
  UpstreamRightPanelTabs as unknown as ComponentType<RightPanelTabsProps>;

export type PatchedChatRightPanelProps = ComponentProps<typeof UpstreamChatRightPanel> & {
  readonly surfaceMode?: AtumSurfaceMode | undefined;
};
export const ChatRightPanel =
  UpstreamChatRightPanel as unknown as ComponentType<PatchedChatRightPanelProps>;

export type PatchedThreadRelationshipsPanelProps = ComponentProps<
  typeof UpstreamThreadRelationshipsPanel
> & {
  readonly presentation?: "code" | "work" | undefined;
};
export const ThreadRelationshipsPanel =
  UpstreamThreadRelationshipsPanel as unknown as ComponentType<PatchedThreadRelationshipsPanelProps>;

export type PatchedThreadDetailsItemsMenuItemsProps = {
  readonly items?: ReadonlyArray<(typeof THREAD_DETAILS_ITEMS)[number]> | undefined;
};
export const ThreadDetailsItemsMenuItems =
  UpstreamThreadDetailsItemsMenuItems as unknown as ComponentType<PatchedThreadDetailsItemsMenuItemsProps>;

export type PatchedScrollToEndButtonProps = ComponentProps<typeof UpstreamScrollToEndButton> & {
  readonly petAvoid?: boolean | undefined;
};
export const ScrollToEndButton =
  UpstreamScrollToEndButton as unknown as ComponentType<PatchedScrollToEndButtonProps>;

export type PatchedDraftHeroHeadlineProps = ComponentProps<typeof UpstreamDraftHeroHeadline> & {
  readonly workProjectSlot?: HTMLElement | null | undefined;
};
export const DraftHeroHeadline =
  UpstreamDraftHeroHeadline as unknown as ComponentType<PatchedDraftHeroHeadlineProps>;

export type PatchedChatComposerProps = ComponentProps<typeof UpstreamChatComposer> & {
  readonly workProjectPicker?: ReactNode | undefined;
  readonly canResume?: boolean | undefined;
  readonly onResume?: (() => void) | undefined;
  readonly runtimeModeLocked?: boolean | undefined;
  readonly relayReview?: boolean | undefined;
};
export const ChatComposer =
  UpstreamChatComposer as unknown as ComponentType<PatchedChatComposerProps>;

export type PatchedPendingThreadRequestsInput = Parameters<
  typeof upstreamUsePendingThreadRequests
>[0] & {
  readonly relayRunId?: RunId | undefined;
};
export const usePendingThreadRequests = upstreamUsePendingThreadRequests as unknown as (
  input: PatchedPendingThreadRequestsInput,
) => ReturnType<typeof upstreamUsePendingThreadRequests>;

export type PatchedComposerSendInput = Parameters<typeof upstreamUseComposerSend>[0] & {
  readonly relayReview?: boolean | undefined;
};
export const useComposerSend = upstreamUseComposerSend as unknown as (
  input: PatchedComposerSendInput,
) => ReturnType<typeof upstreamUseComposerSend>;
