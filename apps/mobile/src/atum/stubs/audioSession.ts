// Atum Work graft (§3.6 decision 7): no code path in the graft may call `setCategory`, `setMode`
// or `setActive`. Replaces `lib/audioSession` and `lib/videoAudioSession`: tokens are handed out
// but never own the session, activation always rejects (so callers never start playback), and the
// fullscreen-video hooks are constant.
import * as Schema from "effect/Schema";

type AudioSessionToken = {
  readonly kind: "playback" | "recording";
  readonly onCancel?: () => void;
  readonly onRelease?: () => void;
  released: boolean;
};

export class AtumAudioSessionUnavailableError extends Schema.TaggedError<AtumAudioSessionUnavailableError>()(
  "AtumAudioSessionUnavailableError",
  {},
) {
  override get message(): string {
    return "Audio playback is not available in Atum Work.";
  }
}

export function pauseAudioPlayer(player: { pause(deactivateSession?: boolean): void }): void {
  // `false`: never let expo-audio deactivate the shared session Atum owns.
  player.pause(false);
}

export function disposeAudioPlayer(player: {
  pause(deactivateSession?: boolean): void;
  release(): void;
}): void {
  try {
    pauseAudioPlayer(player);
  } finally {
    player.release();
  }
}

export function acquireAudioSession(
  kind: AudioSessionToken["kind"],
  onCancel?: () => void,
  onRelease?: () => void,
): AudioSessionToken {
  return { kind, onCancel, onRelease, released: true };
}

export function isAudioSessionOwner(_token: AudioSessionToken): boolean {
  return false;
}

export function activateAudioSession(_token: AudioSessionToken, ..._rest: ReadonlyArray<unknown>) {
  return Promise.reject(new AtumAudioSessionUnavailableError({}));
}

export function releaseAudioSession(_token: AudioSessionToken): Promise<void> {
  return Promise.resolve();
}

export function createAudioPlaybackSession(..._args: ReadonlyArray<unknown>): never {
  throw new AtumAudioSessionUnavailableError({});
}

// `lib/videoAudioSession`
export function fullscreenVideoOpened(): void {}

export function fullscreenVideoClosed(): void {}

// oxlint-disable-next-line t3code/no-hookless-use-function -- Inert graft stand-in for the aliased hook; the name is the module's API.
export function useFullscreenVideoOpen(): boolean {
  return false;
}

// oxlint-disable-next-line t3code/no-hookless-use-function -- Inert graft stand-in for the aliased hook; the name is the module's API.
export function useMediaAudioSessionHold(_active: boolean): void {}
