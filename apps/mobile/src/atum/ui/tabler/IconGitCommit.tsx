// `@tabler/icons-react-native/IconGitCommit` in the pull request timeline, from Atum's catalog.
import type { ColorValue } from "react-native";

import { AtumPhosphorIcon } from "../AtumPhosphorIcon";

export default function IconGitCommit(props: {
  readonly size: number;
  readonly color?: ColorValue;
}) {
  return <AtumPhosphorIcon icon="git-commit" size={props.size} color={props.color} />;
}
