/**
 * Wave 5 strict anchor-verified seam patches for upstream `apps/web/src/*` files
 * (`routes/__root.tsx` and `rightPanelStore.ts`), dropping modified upstream files
 * inside `apps/web/src/` from 6 down to 1 (`ChatView.tsx`).
 * Every anchor is verified unique against both stock `v0.1.17` and branded (`brand.json`) inputs.
 */
export const TRANSFORM_PATCHES_WAVE5 = {
  "routes/__root.tsx": [
    [
      'import { useBroadcastMode } from "~/hooks/useBroadcastMode";\n',
      'import { useBroadcastMode } from "~/hooks/useBroadcastMode";\nimport { AtumRootOverlays, useAtumColdOpenBootstrap, useAtumRootCommands } from "../atum/rootHooks";\n',
    ],
    [
      "function RootRouteView() {\n  useBroadcastMode(window);\n",
      "function RootRouteView() {\n  useBroadcastMode(window);\n  useAtumRootCommands();\n",
    ],
    [
      "  return (\n    <>\n      <ChatGptWelcomeCoordinator />\n",
      "  return (\n    <>\n      <AtumRootOverlays />\n      <ChatGptWelcomeCoordinator />\n",
    ],
    [
      '        <FirstRunGate\n          enabled={primaryEnvironmentAuthenticated}\n          hostedStatic={authGateState.status === "hosted-static"}\n        >\n',
      '        <FirstRunGate\n          enabled={import.meta.env.VITE_ATUM_WORK_BUILD !== "1" && primaryEnvironmentAuthenticated}\n          hostedStatic={authGateState.status === "hosted-static"}\n        >\n',
    ],
    [
      "function EventRouter({\n  skipInitialBootstrapNavigation,\n}: {\n",
      "export function EventRouter({\n  skipInitialBootstrapNavigation,\n}: {\n",
    ],
    [
      "  const handledBootstrapThreadIdRef = useRef<string | null>(null);\n  const skipInitialBootstrapNavigationRef = useRef(skipInitialBootstrapNavigation);\n",
      "  const handledBootstrapThreadIdRef = useRef<string | null>(null);\n  const skipInitialBootstrapNavigationRef = useRef(skipInitialBootstrapNavigation);\n  const { navigateBootstrapThread } = useAtumColdOpenBootstrap({ pathname, serverWelcome });\n",
    ],
    [
      "      if (!payload.bootstrapProjectId || !payload.bootstrapThreadId) {\n        return;\n      }\n",
      "      if (!payload.bootstrapProjectId) {\n        return;\n      }\n",
    ],
    [
      '      useUiStateStore.getState().setProjectExpanded(bootstrapProjectKey, true);\n\n      if (readPathname() !== "/") {\n',
      '      useUiStateStore.getState().setProjectExpanded(bootstrapProjectKey, true);\n\n      if (!payload.bootstrapThreadId) {\n        return;\n      }\n\n      if (readPathname() !== "/") {\n',
    ],
    [
      '      await navigate({\n        to: "/$environmentId/$threadId",\n        params: {\n          environmentId: payload.environment.environmentId,\n          threadId: payload.bootstrapThreadId,\n        },\n        replace: true,\n      });\n      handledBootstrapThreadIdRef.current = payload.bootstrapThreadId;\n',
      "      handledBootstrapThreadIdRef.current = payload.bootstrapThreadId;\n      await navigateBootstrapThread({\n        environmentId: payload.environment.environmentId,\n        projectId: payload.bootstrapProjectId,\n        bootstrapThreadId: payload.bootstrapThreadId,\n      });\n",
    ],
  ],
  "rightPanelStore.ts": [
    [
      'import type { ChatFileAttachment } from "./types";\n',
      'import type { ChatFileAttachment } from "./types";\nimport { isValidPersistedFileSurface, notifyRightPanelThreadRemoved, stripWorkFileReveal } from "./atum/overrides/rightPanelHooks";\n',
    ],
    [
      'const withoutReveal = (surface: RightPanelSurface): RightPanelSurface => {\n  if (surface.kind !== "pull-request" || surface.revealUrl === undefined) return surface;\n',
      'const withoutReveal = (surface: RightPanelSurface): RightPanelSurface => {\n  if (surface.kind === "file") return stripWorkFileReveal(surface);\n  if (surface.kind !== "pull-request" || surface.revealUrl === undefined) return surface;\n',
    ],
    [
      "            .filter(([threadKey]) => !isPullRequestsPanelKey(threadKey))\n            .map(([threadKey, threadState]) => {\n",
      '            .filter(([threadKey, threadState]) => {\n              if (isPullRequestsPanelKey(threadKey)) return false;\n              if (!threadState || typeof threadState !== "object" || Array.isArray(threadState)) return false;\n              return Array.isArray((threadState as { surfaces?: unknown }).surfaces);\n            })\n            .map(([threadKey, threadState]) => {\n',
    ],
    [
      '                    if (surface.kind === "file") {\n                      const revealLine =\n',
      '                    if (surface.kind === "file") {\n                      if (!isValidPersistedFileSurface(surface)) return [];\n                      const revealLine =\n',
    ],
    [
      "                      const { tabMode, ...rest } = surface;\n",
      "                      const { tabMode, ...rest } = stripWorkFileReveal(surface);\n",
    ],
    [
      "                  ...(validThreadState?.maximized === true ? { maximized: true as const } : {}),\n                },\n              ];\n            }),\n        )\n",
      "                  ...(validThreadState?.maximized === true ? { maximized: true as const } : {}),\n                },\n              ] as const;\n            })\n            .filter(([threadKey, next]) => {\n              const raw = (persistedState.byThreadKey as Record<string, ThreadRightPanelState>)[threadKey];\n              return !(Array.isArray(raw?.surfaces) && raw.surfaces.length > 0 && next.surfaces.length === 0);\n            }),\n        )\n",
    ],
    [
      "      removeThread: (ref) =>\n        set((state) => {\n",
      "      removeThread: (ref) => {\n        notifyRightPanelThreadRemoved(ref);\n        set((state) => {\n",
    ],
    [
      "            closeRevisionByThreadKey,\n            terminalObservationsByThreadKey,\n          };\n        }),\n    }),\n",
      "            closeRevisionByThreadKey,\n            terminalObservationsByThreadKey,\n          };\n        });\n      },\n    }),\n",
    ],
  ],
};
