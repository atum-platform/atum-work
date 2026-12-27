import type { ComponentType } from "react";

import * as UpstreamRoot from "../../routes/__root";

export interface EventRouterProps {
  readonly skipInitialBootstrapNavigation: boolean;
}

export const EventRouter = (
  UpstreamRoot as unknown as { readonly EventRouter: ComponentType<EventRouterProps> }
).EventRouter;
