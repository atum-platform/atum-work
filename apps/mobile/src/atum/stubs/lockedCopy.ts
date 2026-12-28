// Atum Work graft: the locked strings the tier-1 stubs show. A view of the single locked table in
// `../copy.ts` (P1-E lock, 2026-12-21), so a stub can never drift from the lock.
import { ATUM_MOBILE_GRAFT_EN_COPY as copy } from "../copy";

export const ATUM_GRAFT_LOCKED_COPY = Object.freeze({
  previewOnMacTitle: copy.previewOnMacTitle,
  previewOnMacBody: copy.previewOnMacBody,
  openOnMac: copy.openOnMac,
  dismiss: copy.dismiss,
} as const);
