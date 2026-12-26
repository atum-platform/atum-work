import type { WorkPanelHighlightTarget } from "@t3tools/contracts";
import type { ComponentProps, ComponentType } from "react";

import { OfficePages as UpstreamOfficePages } from "../../components/files/office/OfficePages";
import UpstreamPresentation from "../../components/files/office/Presentation";
import UpstreamSpreadsheet from "../../components/files/office/Spreadsheet";

export type PresentationSlideInfo = {
  readonly slideIndex: number;
  readonly slideCount: number;
};

export type PatchedPresentationProps = ComponentProps<typeof UpstreamPresentation> & {
  readonly onSlideChange?: ((slide: PresentationSlideInfo) => void) | undefined;
  readonly onSlideFeedback?: ((slide: PresentationSlideInfo) => void) | undefined;
  readonly initialSlide?: number | undefined;
  readonly targetSlide?: number | undefined;
  readonly highlight?: WorkPanelHighlightTarget | undefined;
  readonly navigationRequestId?: number | undefined;
};
export const Presentation =
  UpstreamPresentation as unknown as ComponentType<PatchedPresentationProps>;

export type PatchedSpreadsheetProps = ComponentProps<typeof UpstreamSpreadsheet> & {
  readonly initialSheet?: string | undefined;
  readonly targetSheet?: string | undefined;
  readonly highlight?: WorkPanelHighlightTarget | undefined;
  readonly navigationRequestId?: number | undefined;
  readonly onSheetChange?: ((sheetName: string) => void) | undefined;
};
export const Spreadsheet = UpstreamSpreadsheet as unknown as ComponentType<PatchedSpreadsheetProps>;

export type PatchedOfficePagesProps = ComponentProps<typeof UpstreamOfficePages> & {
  readonly initialPage?: number | undefined;
};
export const OfficePages = UpstreamOfficePages as unknown as ComponentType<PatchedOfficePagesProps>;
