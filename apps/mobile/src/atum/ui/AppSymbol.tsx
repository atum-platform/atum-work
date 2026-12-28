// Tier 1 for `components/ui/AppSymbol` (REQ-WORK-NATIVE-CHROME-NORMALIZATION-01): the same icons as the
// rest of Atum Mobile, from the same catalog, in place of SF Symbols and Tabler. Native bar buttons
// and UIKit menus name their icons to UIKit directly and never come through here.
import { StyleSheet, View, type ViewStyle } from "react-native";
import { withUniwind } from "uniwind";

import type { AppSymbolViewProps } from "../../components/ui/AppSymbol.android";
import { AtumPhosphorIcon } from "./AtumPhosphorIcon";
import { atumIconFor } from "./atumPhosphorIcons";

export type { SFSymbol } from "expo-symbols";
export type { AppSymbolName, AppSymbolViewProps } from "../../components/ui/AppSymbol.android";

/** `expo-symbols`' default size. */
const DEFAULT_SIZE = 24;

function AppSymbolView(props: AppSymbolViewProps) {
  const icon = atumIconFor(props.name);
  if (icon === null) return props.fallback ?? null;
  // react-native-svg applies style.transform to its inner path around (0,0), so a rotated icon
  // draws outside its box. Transform a wrapping View instead, as upstream does on Android.
  const style = StyleSheet.flatten(props.style) as ViewStyle | undefined;
  const transformed = style?.transform !== undefined;
  const drawn = (
    <AtumPhosphorIcon
      icon={icon}
      size={props.size ?? DEFAULT_SIZE}
      color={props.tintColor}
      accessibilityLabel={props.accessibilityLabel}
      style={transformed ? undefined : style}
      testID={props.testID}
    />
  );
  return transformed ? <View style={style}>{drawn}</View> : drawn;
}

export const SymbolView = withUniwind(AppSymbolView);
