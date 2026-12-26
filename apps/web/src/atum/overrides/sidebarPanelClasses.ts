/**
 * Tailwind v4 scans `apps/web/src/**` on disk for utility class candidates. Because
 * `components/ui/sidebar.tsx` and `routes/_chat.settings.tsx` are restored to stock `v0.1.17`
 * and patched at Vite transform time via `vite/atumWorkPatches.mjs`, listing the Work-only
 * `panels` variant utility classes here ensures Tailwind always emits their rules.
 */
export const ATUM_SIDEBAR_PANEL_UTILITIES = [
  "group-data-[side=left]:pe-(--atum-panel-gap)",
  "group-data-[side=right]:ps-(--atum-panel-gap)",
  "group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+var(--atum-panel-gap))]",
  "group-data-[variant=panels]:overflow-hidden",
  "group-data-[variant=panels]:rounded-(--atum-r-panel)",
  "group-data-[variant=panels]:shadow-(--atum-roster-rim)",
  "group-data-[variant=panels]:group-data-[side=left]:-right-3",
  "md:peer-data-[variant=panels]:h-dvh",
  "md:peer-data-[variant=panels]:overflow-hidden",
  "md:peer-data-[variant=panels]:rounded-(--atum-r-panel)",
  "md:peer-data-[variant=panels]:shadow-(--atum-main-edge)",
] as const;
