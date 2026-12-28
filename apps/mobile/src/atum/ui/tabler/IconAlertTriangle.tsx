// `@tabler/icons-react-native/IconAlertTriangle` in the pull request conflict badge, from Atum's
// catalog. Upstream draws it twice: filled with the surface colour to cut the badge out of the icon
// behind it, then in the warning colour. A catalog icon has no fill, so the cut-out is a halo.
import type { ColorValue } from "react-native";

import { AtumPhosphorIcon } from "../AtumPhosphorIcon";

const CUT_OUT_WIDTH = 36;

export default function IconAlertTriangle(props: {
  readonly size: number;
  readonly color?: ColorValue;
  readonly fill?: ColorValue;
}) {
  return (
    <AtumPhosphorIcon
      icon="warning"
      size={props.size}
      color={props.color}
      halo={props.fill === undefined ? undefined : CUT_OUT_WIDTH}
    />
  );
}
