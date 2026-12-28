// Atum Work graft: the product names Work shows in place of T3's (REQ-T3-MOBILE-UI-ASSIMILATION-01).
// Names only, no prose. The Work root shows no name at all (REQ-WORK-NATIVE-CHROME-NORMALIZATION-01).
// Any new sentence goes through a copy lock.
/* oxlint-disable t3code/no-untranslated-copy -- product names; the graft loads no catalogs (§3.5) */
export const ATUM_WORK_BRAND = Object.freeze({
  /** The product, where T3 showed "T3 Code" with its logo. */
  productName: "Atum Work",
  /** The mark's spoken name. */
  markLabel: "Atum",
} as const);
