// Atum Work graft tier 1: replaces `src/components/T3Wordmark.tsx` (REQ-T3-MOBILE-UI-ASSIMILATION-01).
// Same export and props, so no call site changes (Desktop Work does the same under the same name).
// The one remaining slot is the thread work log's tinted "t3-code" source icon, so it draws the
// single-colour eclipse glyph, a little larger than the T3 letters' cap height so it stays legible.
import type { ColorValue } from "react-native";

import { AtumEclipseMark } from "./AtumEclipseMark";
import { ATUM_WORK_BRAND } from "./brand";

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  return (
    <AtumEclipseMark
      accessibilityLabel={ATUM_WORK_BRAND.markLabel}
      variant="glyph"
      size={Math.round(props.height * 1.3)}
      {...(props.color === undefined ? {} : { color: props.color })}
      {...(props.colorClassName === undefined ? {} : { colorClassName: props.colorClassName })}
    />
  );
}
