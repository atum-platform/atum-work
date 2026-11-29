// The picker kit: T3's own picker components, unchanged, behind one entry for hosts outside T3.
// Ids that T3 brands (instance ids, driver kinds) are plain strings here; the brands are type-only.
import "./picker-kit.css";

import {
  ComposerEffortColumnView as T3ComposerEffortColumnView,
  EffortLevelRows as T3EffortLevelRows,
  NoEffortRow as T3NoEffortRow,
} from "../../../apps/web/src/components/chat/ComposerEffortColumnView";
import { ModelListRow as T3ModelListRow } from "../../../apps/web/src/components/chat/ModelListRow";
import {
  modelPickerModelKey as t3ModelPickerModelKey,
  parseModelPickerModelKey as t3ParseModelPickerModelKey,
} from "../../../apps/web/src/components/chat/modelPickerKeys";
import { ModelPickerSidebar as T3ModelPickerSidebar } from "../../../apps/web/src/components/chat/ModelPickerSidebar";
import { ProviderInstanceIcon as T3ProviderInstanceIcon } from "../../../apps/web/src/components/chat/ProviderInstanceIcon";
import {
  Combobox as T3Combobox,
  ComboboxEmpty as T3ComboboxEmpty,
  ComboboxList as T3ComboboxList,
  ComboboxSearchInput as T3ComboboxSearchInput,
} from "../../../apps/web/src/components/ui/combobox";
import {
  deriveProviderInstanceEntries,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../../apps/web/src/providerInstances";
import type * as Api from "./api";

// T3's branded id types, reached through the functions that take them.
type ServerProvider = Parameters<typeof deriveProviderInstanceEntries>[0][number];
type ProviderInstanceId = ServerProvider["instanceId"];
type ProviderDriverKind = ServerProvider["driver"];

export type * from "./api";

export { PickerKitI18nProvider, pickerKitWords, resolvePickerKitLocale } from "./i18n";

export const ModelPickerSidebar = T3ModelPickerSidebar as unknown as typeof Api.ModelPickerSidebar;
export const ModelListRow = T3ModelListRow as unknown as typeof Api.ModelListRow;
export const ProviderInstanceIcon =
  T3ProviderInstanceIcon as unknown as typeof Api.ProviderInstanceIcon;
export const ComposerEffortColumnView =
  T3ComposerEffortColumnView as typeof Api.ComposerEffortColumnView;
export const EffortLevelRows = T3EffortLevelRows as typeof Api.EffortLevelRows;
export const NoEffortRow: typeof Api.NoEffortRow = T3NoEffortRow;
export const Combobox = T3Combobox as unknown as typeof Api.Combobox;
export const ComboboxSearchInput =
  T3ComboboxSearchInput as unknown as typeof Api.ComboboxSearchInput;
export const ComboboxList = T3ComboboxList as unknown as typeof Api.ComboboxList;
export const ComboboxEmpty = T3ComboboxEmpty as unknown as typeof Api.ComboboxEmpty;

// The fields a server snapshot needs but a picker never reads.
const CHECKED_AT = "1970-01-01T00:00:00.000Z";

export const pickerProviderEntries: typeof Api.pickerProviderEntries = (providers) =>
  deriveProviderInstanceEntries(
    providers.map((provider) => ({
      instanceId: provider.instanceId as ProviderInstanceId,
      driver: provider.driver as ProviderDriverKind,
      ...(provider.displayName ? { displayName: provider.displayName } : {}),
      ...(provider.accentColor ? { accentColor: provider.accentColor } : {}),
      ...(provider.iconUrl ? { iconUrl: provider.iconUrl } : {}),
      ...(provider.message ? { message: provider.message } : {}),
      enabled: provider.enabled ?? true,
      installed: provider.installed ?? true,
      version: null,
      status: provider.status,
      auth: { status: provider.signedIn === false ? "unauthenticated" : "authenticated" },
      checkedAt: CHECKED_AT,
      models: provider.models.map((model) => ({
        slug: model.slug,
        name: model.name,
        ...(model.subProvider ? { subProvider: model.subProvider } : {}),
        isCustom: false,
        capabilities: null,
      })),
      slashCommands: [],
      skills: [],
    })),
  ) as unknown as ReturnType<typeof Api.pickerProviderEntries>;

export const showInstanceBadge: typeof Api.showInstanceBadge = (entry, entries) =>
  shouldShowInstanceBadge(
    entry as unknown as ProviderInstanceEntry,
    entries as unknown as ReadonlyArray<ProviderInstanceEntry>,
  );

export const modelPickerModelKey: typeof Api.modelPickerModelKey = (instanceId, slug) =>
  t3ModelPickerModelKey(instanceId as ProviderInstanceId, slug);

export const parseModelPickerModelKey: typeof Api.parseModelPickerModelKey =
  t3ParseModelPickerModelKey;
