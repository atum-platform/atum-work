// Atum Work graft tier 1: replaces `src/components/BrandMark.tsx` (REQ-T3-MOBILE-UI-ASSIMILATION-01).
// The loading, welcome and about surfaces show the Atum Eclipse badge and "Atum Work": never T3's
// icon, its name or a Dev/Preview stage badge. No tagline: the graft ships only locked copy.
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { AtumEclipseMark } from "./AtumEclipseMark";
import { ATUM_WORK_BRAND } from "./brand";

export function BrandMark(props: { readonly compact?: boolean; readonly stageLabel?: string }) {
  const compact = props.compact ?? false;
  return (
    <View
      accessible
      accessibilityLabel={ATUM_WORK_BRAND.productName}
      accessibilityRole="header"
      className="flex-row items-center gap-3"
    >
      <AtumEclipseMark size={compact ? 32 : 44} />
      <Text className="text-lg font-t3-semibold tracking-[-0.4px] text-foreground">
        {ATUM_WORK_BRAND.productName}
      </Text>
    </View>
  );
}
