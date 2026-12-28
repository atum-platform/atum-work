// Graft stand-in for voice input (§3.6 decision 7): Atum owns the microphone and audio session.
// Dictation is never available, so composers hide their microphone control (`isAvailable: false`).
import { useState, type ReactNode } from "react";
import { View } from "react-native";
import { makeMutable } from "react-native-reanimated";
import type { VoiceInputPhase, VoiceInputState } from "@t3tools/client-runtime/voice-input";

import type { useVoiceInputController as UpstreamUseVoiceInputController } from "../../features/voice-input/useVoiceInputController";

const IDLE_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };
const audioLevels = makeMutable<ReadonlyArray<number>>([]);

export function GlobalVoiceInputControl(props: { readonly children: ReactNode }) {
  // Same layout box as upstream, without the dictation pill.
  return <View className="flex-1">{props.children}</View>;
}

export function CompactVoiceWaveform(_props: unknown) {
  return null;
}

export function VoiceWaveform(_props: unknown) {
  return null;
}

export function ComposerDictationLevelPill(_props: unknown) {
  return null;
}

export function ComposerDictationError(_props: unknown) {
  return null;
}

export function ComposerDictationButton(_props: unknown) {
  return null;
}

type VoiceInputController = ReturnType<typeof UpstreamUseVoiceInputController>;

const inertController: VoiceInputController = {
  isAvailable: false,
  state: IDLE_STATE,
  audioLevels,
  elapsedSeconds: 0,
  draftHadText: false,
  isBusy: false,
  freezesEditor: false,
  blocksSubmission: false,
  start: () => {},
  stop: async () => {},
  cancel: () => {},
  discard: () => {},
  sendPending: false,
  queueSend: () => false,
};

// oxlint-disable-next-line t3code/no-hookless-use-function -- Inert graft stand-in for the aliased hook; the name is the module's API.
export function useVoiceInputController(_input: unknown): VoiceInputController {
  return inertController;
}

export function resolveVoiceComposerPresentation(
  _state: VoiceInputState,
  _resolve?: unknown,
): { readonly statusLabel: string | null } {
  return { statusLabel: null };
}

export function resolvePendingDictationSend(input: {
  readonly phase: VoiceInputPhase;
  readonly committed: boolean;
  readonly sameOwner: boolean;
}): "wait" | "send" | "clear" {
  if (!input.sameOwner || input.phase === "error") return "clear";
  if (input.phase !== "idle") return "wait";
  return input.committed ? "send" : "clear";
}

/**
 * The fields of upstream's global voice input that code outside voice input reads
 * (`ThreadDetailScreen`: `session.ownerKey`, `session.controller.currentState`, `session.cancel`).
 */
const inertSession = {
  ownerKey: null,
  controller: { currentState: IDLE_STATE, stop: () => {} },
  cancel: (_ownerKey: string | null) => {},
  subscribe: (_listener: () => void) => () => {},
};

// oxlint-disable-next-line t3code/no-hookless-use-function -- Inert graft stand-in for the aliased hook; the name is the module's API.
export function useGlobalVoiceInput() {
  return {
    state: IDLE_STATE,
    ownerKey: null,
    ownerFocused: false,
    isAvailable: false,
    isBusy: false,
    audioLevels,
    label: null,
    session: inertSession,
    stop: () => {},
    cancel: () => {},
  } as const;
}

/**
 * The player and status hook used by `ThreadInlineFilePreview` are inert.
 * `stubs/audioSession.ts` refuses activation,
 * so `play()` is never reached, and if it were, nothing would play.
 */
const idleStatus = {
  id: "atum-inert",
  currentTime: 0,
  duration: 0,
  playing: false,
  isLoaded: false,
  isBuffering: false,
  didJustFinish: false,
  loop: false,
  mute: false,
  playbackRate: 1,
  playbackState: "idle",
  timeControlStatus: "paused",
  reasonForWaitingToPlay: "",
  shouldCorrectPitch: false,
};

function createInertAudioPlayer() {
  return {
    id: "atum-inert",
    playing: false,
    paused: true,
    isLoaded: false,
    currentTime: 0,
    duration: 0,
    currentStatus: idleStatus,
    addListener: (_event: string, _listener: (...args: unknown[]) => void) => ({
      remove: () => {},
    }),
    removeAllListeners: (_event?: string) => {},
    play: () => {},
    pause: (_deactivateSession?: boolean) => {},
    replace: (_source: unknown) => {},
    seekTo: async (_seconds: number) => {},
    release: () => {},
  };
}

// oxlint-disable-next-line t3code/no-hookless-use-function -- Matches expo-audio without loading its native session.
export function useAudioPlayerStatus() {
  return idleStatus;
}

export function usePlaybackAudioPlayer(_uri: string | null) {
  return useState(createInertAudioPlayer)[0];
}

export function createVoiceRecorder(..._args: ReadonlyArray<unknown>): never {
  throw new Error("Voice input is handled by Atum.");
}
