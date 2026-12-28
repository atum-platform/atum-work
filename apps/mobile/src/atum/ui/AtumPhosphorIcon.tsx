// Draws one icon of Atum's canonical Phosphor catalog (`atumPhosphorIcons.ts`).
import type { ColorValue, StyleProp, ViewStyle } from "react-native";
import Svg, { Path } from "react-native-svg";

import {
  ATUM_PHOSPHOR_VIEW_BOX,
  type AtumPhosphorIconRef,
  atumPhosphorPaths,
} from "./atumPhosphorIcons";

export function AtumPhosphorIcon(props: {
  readonly icon: AtumPhosphorIconRef;
  readonly size: number;
  readonly color?: ColorValue | null;
  /** Widens the strokes by this many view box units, to cut the icon out of what is behind it. */
  readonly halo?: number;
  readonly accessibilityLabel?: string;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
}) {
  const color = props.color ?? "currentColor";
  const label = props.accessibilityLabel;
  return (
    <Svg
      viewBox={ATUM_PHOSPHOR_VIEW_BOX}
      width={props.size}
      height={props.size}
      style={props.style}
      testID={props.testID}
      // Unlabelled, the icon is decoration: an Svg is not an accessibility element by default.
      {...(label
        ? { accessible: true, accessibilityLabel: label, accessibilityRole: "image" }
        : {})}
    >
      {atumPhosphorPaths(props.icon).map((d) => (
        <Path
          key={d}
          d={d}
          fill={color}
          {...(props.halo ? { stroke: color, strokeWidth: props.halo } : {})}
        />
      ))}
    </Svg>
  );
}
