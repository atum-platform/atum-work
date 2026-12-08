import type { ComponentType, ReactNode, RefObject } from "react";

export type PetState =
  | "idle"
  | "wave"
  | "run"
  | "failed"
  | "review"
  | "jump"
  | "waiting"
  | "lounging"
  | "sleep"
  | "carried";

export type PetPose = PetState;
export type PetLocomotion = "walk" | "hop" | "float" | "fly";

export interface PetHold {
  slug: string;
  displayName?: string;
  reason: string;
}

export interface PetSizeClass {
  naturalHeightPt: number;
}

export interface PetAnchor {
  footY: number;
  centerX: number;
}

export interface PetBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PetInfo {
  enabled: boolean;
  held?: PetHold | null;
  slug?: string;
  displayName?: string;
  mime?: string;
  spritesheetBase64?: string;
  spritesheetRevision?: string;
  frameW?: number;
  frameH?: number;
  framesPerState?: number;
  framesByState?: Record<string, number>;
  framesByRow?: Record<string, number>;
  loopMs?: number;
  scale?: number;
  size?: number;
  stateRows?: string[];
  sizeClass?: PetSizeClass;
  anchor?: PetAnchor;
  bounds?: Record<string, PetBounds>;
  locomotion?: PetLocomotion;
}

export interface PetCommand {
  action: "go" | "wave" | "jump" | "sit" | "lounge" | "sleep";
  place?: "left" | "right" | "center";
}

export interface PetSignals {
  work: "idle" | "working" | "waiting" | "failed";
  idleMs: number;
  away: boolean;
  reducedMotion: boolean;
}

export interface PetAction {
  id: string;
  label: string;
  disabled?: boolean;
  run(): void;
}

export interface PetPresentation {
  lastActiveAt: number;
  commands: readonly PetCommand[];
  pickerOpen?: boolean;
  menuOpen?: boolean;
  glassOpen?: boolean;
  pose?: PetState;
  position?: { x: number; y: number };
}

export interface PetPresentationStore {
  get(): PetPresentation;
  set(value: PetPresentation): void;
  listen(listener: (next: PetPresentation, previous?: PetPresentation) => void): () => void;
}

export interface PetPresentationHandle {
  store: PetPresentationStore;
  release(): void;
}

export interface PetStageLayerProps {
  host: Element;
  box: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}

export interface PetStageMenuProps {
  actions: readonly PetAction[];
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export interface PetStageProps {
  info: PetInfo;
  work: PetSignals["work"];
  still: boolean;
  principal?: string;
  agent?: string;
  rng?: () => number;
  actions?: readonly PetAction[];
  onMenuOpen?: (open: boolean) => void;
  onPetClick?: () => void;
  roaming?: boolean;
  decorative?: boolean;
  Menu?: ComponentType<PetStageMenuProps>;
  Layer?: ComponentType<PetStageLayerProps>;
  holdPresentation?: (principal: string, now: number) => PetPresentationHandle;
}

export declare const SLEEP_AFTER_MS: number;
export declare function hasValidPetPresentationMetadata(value: PetInfo): boolean;
export declare function clampMenuPosition(
  anchor: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
): { left: number; top: number };
export declare function holdPetPresentation(principal: string, now: number): PetPresentationHandle;
export declare function PetStage(props: PetStageProps): ReactNode;

export interface PetSpan {
  left: number;
  right: number;
}

export interface PetPerchSpan extends PetSpan {
  id: string;
  y: number;
}

/** The kit's measured world: stage-local floor line, walkable floor spans and perches. */
export interface PetWorld {
  width: number;
  floorY: number;
  free: readonly PetSpan[];
  perches: readonly PetPerchSpan[];
  reach?: number;
}

/** DOM adapter: measures the `[data-pet-stage-root]` around `stage` into a world. */
export declare function readPetWindowWorld(
  stage: HTMLElement,
  body: HTMLElement,
  size: { width: number; height: number; footY?: number },
  dock?: HTMLElement,
): PetWorld;
