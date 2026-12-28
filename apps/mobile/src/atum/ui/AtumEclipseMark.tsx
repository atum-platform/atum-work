// The Atum Eclipse (`ios/Vendor/AtumDesign/marks/eclipse.json` geometry). `badge` is Desktop Work's
// badge (`atum-work/assets/T3Wordmark.tsx`) in fixed brand colours for any ground; `glyph` is the
// single-colour crescent and moon for tinted icon slots (REQ-T3-MOBILE-UI-ASSIMILATION-01).
import type { ColorValue } from "react-native";
import Svg, { Circle, ClipPath, Defs, G, Path, Rect } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);
const ThemedCircle = withUniwind(Circle);

export const ATUM_ECLIPSE = Object.freeze({
  viewBox: "0 0 64 64",
  bone: "#EFEEEA",
  night: "#141311",
  disc: { cx: 32, cy: 32, r: 28.5 },
  shadow: { cx: 29.5, cy: 34.5, r: 25.5 },
  moon: { cx: 49.5, cy: 14.5, r: 4.8 },
} as const);

function circlePath(circle: { cx: number; cy: number; r: number }): string {
  const { cx, cy, r } = circle;
  return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0Z`;
}

/** The crescent: the disc minus the shadow disc, clipped to the disc. */
const CRESCENT_PATH = `${circlePath(ATUM_ECLIPSE.disc)}${circlePath(ATUM_ECLIPSE.shadow)}`;

export function AtumEclipseMark(props: {
  readonly size: number;
  /** `badge` (default): the brand badge. `glyph`: a single-colour mark for tinted icon slots. */
  readonly variant?: "badge" | "glyph";
  readonly color?: ColorValue;
  /** A Uniwind `accent-*` class for the glyph's colour, as upstream's wordmark takes it. */
  readonly colorClassName?: string;
  readonly accessibilityLabel?: string;
}) {
  const { disc, moon } = ATUM_ECLIPSE;
  const label = props.accessibilityLabel;
  // Unlabelled, the mark is decoration: an Svg is not an accessibility element by default.
  const a11y = label ? { accessible: true, accessibilityLabel: label } : {};

  if (props.variant === "glyph") {
    // A class name wins, as in upstream's wordmark: no fixed colour competes with it.
    const glyphColor = props.colorClassName ? undefined : (props.color ?? ATUM_ECLIPSE.night);
    return (
      <Svg width={props.size} height={props.size} viewBox={ATUM_ECLIPSE.viewBox} {...a11y}>
        <Defs>
          <ClipPath id="atum-eclipse-disc">
            <Circle cx={disc.cx} cy={disc.cy} r={disc.r} />
          </ClipPath>
        </Defs>
        <G clipPath="url(#atum-eclipse-disc)">
          <ThemedPath
            d={CRESCENT_PATH}
            color={glyphColor}
            colorClassName={props.colorClassName}
            fill="currentColor"
            fillRule="evenodd"
          />
        </G>
        <ThemedCircle
          cx={moon.cx}
          cy={moon.cy}
          r={moon.r}
          color={glyphColor}
          colorClassName={props.colorClassName}
          fill="currentColor"
        />
      </Svg>
    );
  }

  const { shadow } = ATUM_ECLIPSE;
  return (
    <Svg width={props.size} height={props.size} viewBox={ATUM_ECLIPSE.viewBox} {...a11y}>
      <Rect width={64} height={64} rx={14.3} fill={ATUM_ECLIPSE.night} />
      <G transform="translate(9.5 9.5) scale(0.703)">
        <Circle cx={disc.cx} cy={disc.cy} r={disc.r} fill={ATUM_ECLIPSE.bone} />
        <Circle cx={shadow.cx} cy={shadow.cy} r={shadow.r} fill={ATUM_ECLIPSE.night} />
        <Circle cx={moon.cx} cy={moon.cy} r={moon.r} fill={ATUM_ECLIPSE.bone} />
      </G>
      <Rect
        x={0.5}
        y={0.5}
        width={63}
        height={63}
        rx={13.8}
        fill="none"
        stroke="rgba(255, 255, 255, 0.12)"
      />
    </Svg>
  );
}
