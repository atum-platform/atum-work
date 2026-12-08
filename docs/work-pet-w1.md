# Native Work Pet (REQ-PETS-TO-WORK-01, Slice W1)

Work renders the owner's companion natively in the Atum web build (`VITE_ATUM_WORK_BUILD === "1"`). Since REQ-WORK-PET-NATIVE-STAGE-01 she roams the whole Work workspace, as in Chats, rather than a strip above the composer. See `docs/work-pet-native-stage-1208.md`.

## Vendored Kit Pet & Provenance

`apps/web/src/atum/pet-kit/pet/` vendors `atum-desktop`'s portable `packages/atum-kit/pet/**` runtime, engine, stage, canvas, and bundled breed spritesheets (`bailey`, `cookie`, `gigi`, `mochi`) byte-for-byte so `atum-work` builds completely standalone without a sibling `atum-desktop` checkout.

- Sync: `node scripts/atum-work/pet-kit.mjs --sync <atum-desktop-repo> [ref]`
- Verify: `node scripts/atum-work/pet-kit.mjs --check`
- Provenance: `apps/web/src/atum/pet-kit/provenance.json` records source commit SHA and per-file SHA-256 digests and byte sizes.

## Native Signals & Host Bridge

- **Pure signal mapper** (`apps/web/src/atum/workPet.logic.ts`): maps listed live threads (`resolveBackgroundThreadRequest`, `threadRuntimeIsActive`, `hasUnseenRunFailure`, `hasUnseenCompletion`) with priority `waiting > working > failed (30 s unseen) > idle`. The open thread wins ties within each tier. Unseen completion rises emit `wave`, and every 3rd consecutive completion without a failure in the session emits `jump`.
- **Inert without a host** (`apps/web/src/atum/WorkPet.tsx`): when `window.atumWork?.getPet` is absent (plain browser, remote web, or older Desktop host), `WorkPet` returns `null` before running hooks — attaching zero listeners, making zero fetches, and never throwing.
- **Host seam** (`apps/web/src/components/chat/workSubmitAccess.ts`): `getPet`, revision-fenced `writePet` (409 conflicts reconcile via `getPet` without replay), `openPetStore`, optional `openPetOverlay`, and `reportAttention({ waiting, finished, working })` (strictly backwards-compatible with `parseWorkAttention`).
- **Menu & suspension**: Wave, Sit, Lounge, Hide, Change pet… (when `openPetStore` exists), and Pop out (when `openPetOverlay` exists); no Chat item (DEC-5). Animation suspends on `document.hidden`, covered (`[inert]`), window blur, and `prefers-reduced-motion: reduce`.
