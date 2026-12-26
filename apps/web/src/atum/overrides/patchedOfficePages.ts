import type { ComponentProps, ComponentType } from "react";

import { OfficePages as UpstreamOfficePages } from "../../components/files/office/OfficePages";

export type PatchedOfficePagesProps = ComponentProps<typeof UpstreamOfficePages> & {
  readonly initialPage?: number | undefined;
};
export const OfficePages = UpstreamOfficePages as unknown as ComponentType<PatchedOfficePagesProps>;
