import type { ComponentProps, ComponentType } from "react";

import type { WorkFileRevealTarget } from "../workPanel";
import UpstreamFilePreviewPanel from "../../components/files/FilePreviewPanel";

export type FilePreviewPanelProps = ComponentProps<typeof UpstreamFilePreviewPanel> & {
  readonly revealTarget?: WorkFileRevealTarget | undefined;
  readonly refreshRevision?: number | undefined;
};

export const FilePreviewPanel =
  UpstreamFilePreviewPanel as unknown as ComponentType<FilePreviewPanelProps>;
