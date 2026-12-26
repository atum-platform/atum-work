import type { WorkPanelHighlightTarget } from "@t3tools/contracts";
import type { ComponentProps, ComponentType } from "react";

import { BrowserDocumentFrame as UpstreamBrowserDocumentFrame } from "../../components/files/BrowserDocumentFrame";

export type PatchedBrowserDocumentFrameProps = ComponentProps<
  typeof UpstreamBrowserDocumentFrame
> & {
  readonly initialPage?: number | undefined;
  readonly initialZoom?: number | undefined;
  readonly initialScroll?: { readonly x: number; readonly y: number } | undefined;
  readonly onPdfViewChange?:
    | ((view: {
        readonly page: number;
        readonly zoom?: number;
        readonly scroll?: { readonly x: number; readonly y: number };
      }) => void)
    | undefined;
  readonly onDocumentTitle?: ((title: string) => void) | undefined;
  readonly targetPage?: number | undefined;
  readonly highlight?: WorkPanelHighlightTarget | undefined;
  readonly navigationRequestId?: number | undefined;
  readonly onShownFrameMessage?:
    | ((event: MessageEvent<unknown>, shownFrame: HTMLIFrameElement | null) => void)
    | undefined;
};

export const BrowserDocumentFrame =
  UpstreamBrowserDocumentFrame as unknown as ComponentType<PatchedBrowserDocumentFrameProps>;
