// Atum Work graft tier 1: replaces `src/components/brandAssets.ts` (REQ-T3-MOBILE-UI-ASSIMILATION-01)
// so T3's app-icon PNGs (prod, nightly and dev) never enter the bundle. Atum's brand surfaces draw
// the vector eclipse (`./AtumEclipseMark.tsx`) instead; an image slot left over gets no source.
export const T3_CODE_BRAND_MARK_SOURCE = null;
