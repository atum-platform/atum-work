// The kit's public types. The build ships this file as dist/picker-kit.d.ts, and src/index.ts is
// typed against it, so the declarations cannot drift from what the build exports.
import type { ChangeEvent, ComponentType, KeyboardEvent, ReactNode, Ref } from "react";

/** A provider check's outcome, as T3 reports it. */
export type PickerProviderStatus = "ready" | "warning" | "error" | "disabled";

export interface PickerKitModel {
  readonly slug: string;
  readonly name: string;
  /** Groups the model under a sub-provider, as OpenCode and OpenRouter do. */
  readonly subProvider?: string | undefined;
}

/** One provider as the host knows it; `pickerProviderEntries` turns these into rail entries. */
export interface PickerKitProvider {
  /** Stable id; model keys and the rail selection use it. */
  readonly instanceId: string;
  /** A T3 driver kind, which picks the logo: codex, claudeAgent, antigravity, opencode, acpRegistry, … */
  readonly driver: string;
  readonly displayName?: string | undefined;
  /** Draws an instance badge in this colour. */
  readonly accentColor?: string | undefined;
  /** An ACP registry agent's icon on the official registry CDN; other URLs are ignored. */
  readonly iconUrl?: string | undefined;
  /** Defaults to true. A disabled provider is dimmed with "Disabled in settings". */
  readonly enabled?: boolean | undefined;
  /** Defaults to true. */
  readonly installed?: boolean | undefined;
  readonly status: PickerProviderStatus;
  /** Why the provider is limited or unavailable; the rail's tooltip names it. */
  readonly message?: string | undefined;
  /** Defaults to true. */
  readonly signedIn?: boolean | undefined;
  readonly models: ReadonlyArray<PickerKitModel>;
}

declare const pickerKitEntry: unique symbol;

/** A rail entry made by `pickerProviderEntries`; pass it back to the kit as is. */
export interface PickerKitEntry {
  readonly instanceId: string;
  readonly driverKind: string;
  readonly displayName: string;
  readonly [pickerKitEntry]: true;
}

export interface ModelPickerSidebarProps {
  readonly selectedInstanceId: string;
  readonly onSelectInstance: (instanceId: string) => void;
  /** Right arrow on the rail moves focus to the search field. */
  readonly onFocusSearch: () => void;
  readonly instanceEntries: ReadonlyArray<PickerKitEntry>;
  /** Shows the Favorites star at the top; `selectedInstanceId` is then "favorites". Default true. */
  readonly showFavorites?: boolean;
  readonly disabledInstanceIds?: ReadonlySet<string>;
  /** Not-ready providers that stay selectable, such as the one already selected. */
  readonly selectableUnavailableInstanceIds?: ReadonlySet<string>;
  readonly getDisabledInstanceTooltip?: (entry: PickerKitEntry) => string;
}

export interface ModelListRowProps {
  /** The row's position in the list, for keyboard highlight. */
  readonly index: number;
  readonly slug: string;
  readonly name: string;
  readonly subProvider?: string | undefined;
  readonly instanceId: string;
  readonly driverKind: string;
  readonly providerDisplayName: string;
  readonly providerAccentColor?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
  readonly isFavorite: boolean;
  /** In Favorites every row is starred, so the star shows only on hover. */
  readonly favoriteStarOnHover?: boolean;
  readonly isSelected: boolean;
  /** Marks this instance apart from another of the same provider. */
  readonly showInstanceBadge: boolean;
  readonly showNewBadge?: boolean;
  readonly unavailable?: boolean;
  /** A ⌘-number hint, such as "⌘1". */
  readonly jumpLabel?: string | null;
  /** Disables the row and explains why on hover. */
  readonly disabledReason?: string | null;
  /** A second line under the name, such as a price or a note. */
  readonly subtitle?: ReactNode;
  /** Before the favorite star, such as marks for where the model runs or a short status. */
  readonly trailing?: ReactNode;
  readonly onToggleFavorite: (instanceId: string, slug: string) => void;
}

export interface ProviderInstanceIconProps {
  readonly driverKind: string;
  readonly displayName: string;
  readonly accentColor?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
  readonly showBadge?: boolean;
  readonly badgeContent?: "initials" | "none";
  readonly size?: "default" | "compact";
  readonly className?: string;
  readonly iconClassName?: string;
  readonly badgeClassName?: string;
  /** The surface behind the badge's ring. */
  readonly indicatorBackground?: string;
}

/** One level the effort column offers. */
export interface EffortLevel {
  readonly id: string;
  readonly label: string;
  /** Shown on hover. */
  readonly description?: string | undefined;
  readonly isDefault?: boolean | undefined;
}

export interface EffortLevelRowsProps {
  /** Names the radio group, such as the model's reasoning option. */
  readonly label: string;
  readonly levels: ReadonlyArray<EffortLevel>;
  readonly selectedId: string | null | undefined;
  readonly onSelect: (id: string) => void;
  readonly locked?: boolean | undefined;
  readonly lockedNote?: ReactNode;
}

export interface ComposerEffortColumnViewProps {
  readonly heading: string;
  /** The selected model's short name, at the heading's end. */
  readonly modelLabel?: ReactNode;
  readonly levels?: ReadonlyArray<EffortLevel> | undefined;
  /** Names the levels' radio group; the heading by default. */
  readonly levelsLabel?: string | undefined;
  readonly selectedId?: string | null | undefined;
  readonly onSelect?: (id: string) => void;
  readonly locked?: boolean | undefined;
  readonly lockedNote?: ReactNode;
  /** Rows below the levels, or instead of them. */
  readonly children?: ReactNode;
}

/** The subset of base-ui's Combobox root the picker uses; values are `modelPickerModelKey` keys. */
export interface ComboboxProps {
  readonly items: ReadonlyArray<string>;
  readonly filteredItems?: ReadonlyArray<string>;
  /** Pass null: the host filters. */
  readonly filter?: null;
  readonly value?: string | null;
  readonly onValueChange?: (value: string | null) => void;
  readonly onItemHighlighted?: (value: string | undefined) => void;
  /** Keep true: the list renders in place, not in a popup. */
  readonly inline?: boolean;
  readonly open?: boolean;
  readonly autoHighlight?: boolean;
  readonly children?: ReactNode;
}

export interface ComboboxSearchInputProps {
  readonly placeholder?: string;
  readonly value?: string;
  readonly onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly ref?: Ref<HTMLInputElement>;
  readonly autoFocus?: boolean;
}

export interface ComboboxListProps {
  readonly className?: string;
  readonly children?: ReactNode;
}

export declare const ModelPickerSidebar: ComponentType<ModelPickerSidebarProps>;
export declare const ModelListRow: ComponentType<ModelListRowProps>;
export declare const ProviderInstanceIcon: ComponentType<ProviderInstanceIconProps>;
export declare const ComposerEffortColumnView: ComponentType<ComposerEffortColumnViewProps>;
export declare const EffortLevelRows: ComponentType<EffortLevelRowsProps>;
export declare const NoEffortRow: ComponentType;
export declare const Combobox: ComponentType<ComboboxProps>;
export declare const ComboboxSearchInput: ComponentType<ComboboxSearchInputProps>;
export declare const ComboboxList: ComponentType<ComboboxListProps>;
export declare const ComboboxEmpty: ComponentType<ComboboxListProps>;

export interface PickerKitI18nProviderProps {
  /** A BCP 47 tag such as "vi" or "zh-Hant"; locales the kit has no words for render English. */
  readonly locale?: string | undefined;
  readonly children?: ReactNode;
}

/** Sets up the kit's words for a host without GT of its own. Wrap every kit component in it. */
export declare const PickerKitI18nProvider: ComponentType<PickerKitI18nProviderProps>;
/** The locale code the kit will use for a requested locale: a known one, else "en". */
export declare function resolvePickerKitLocale(locale: string | undefined): string;

/** Words the host passes into the kit, in the kit's locales. */
export interface PickerKitWords {
  readonly searchModels: string;
  readonly effort: string;
  readonly options: string;
  readonly on: string;
  readonly off: string;
}

/** The host-side words for a locale (as `resolvePickerKitLocale` resolves it). */
export declare function pickerKitWords(locale: string | undefined): PickerKitWords;

/** Turns the host's providers into rail entries, with T3's readiness and badge rules. */
export declare function pickerProviderEntries(
  providers: ReadonlyArray<PickerKitProvider>,
): ReadonlyArray<PickerKitEntry>;
/** Whether the row of this entry's models shows an instance badge (two of one driver). */
export declare function showInstanceBadge(
  entry: PickerKitEntry,
  entries: ReadonlyArray<PickerKitEntry>,
): boolean;
/** The combobox value for one model. */
export declare function modelPickerModelKey(instanceId: string, slug: string): string;
export declare function parseModelPickerModelKey(
  key: string,
): { readonly instanceId: string; readonly slug: string } | null;
