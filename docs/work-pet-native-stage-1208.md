# Work pet on the native stage (REQ-WORK-PET-NATIVE-STAGE-01)

Owner request (Minh, 2026-12-08 09:18 ICT): "Pets've been moved to Work - but only confined to the top of
the composer? Can't jump down, can't even be dropped outside of that one place? How does Hermes natively do
it, we should basically do the exactly same thing"

## Root cause

`WorkPet` put `PetStage` inside its own 224px (`h-56 bottom-full`) box carrying `data-pet-stage-root`. The
kit's `petStageRoot()` therefore resolved to that strip. Her floor was the composer's top edge, she had no
perches, and every drag was clamped to the strip.

## What Work does now (the same as Chats)

Chats puts `data-pet-stage-root` on its main split (atum-desktop `apps/desktop/src/app/atum/shell-frame.tsx`,
`data-atum-main-split`). The split holds the thread column and the side panel, not the roster list. Work now
uses the same boundary, with no custom physics. The vendored kit (`apps/web/src/atum/pet-kit/pet/`) is
unchanged.

| Marker                       | Where (Work)                                                                                | Why                                                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `data-pet-stage-root="work"` | ChatView's workspace split (`data-atum-panel-split`: the thread column and the right panel) | `PetStage` portals its `absolute inset-0` window layer here. The split's bottom edge is her floor. The thread list sidebar stays outside it. |
| `data-pet-perch="composer"`  | `ComposerSurface.Host`, the visible rounded card                                            | Her feet land on the card's top border. They do not land on the shell's padding or the context row.                                          |
| `data-matrix-composer-dock`  | The composer anchor (`draftHeroComposerAnchorRef`)                                          | This is the kit's native "furniture" hook. Approvals stacked above the composer keep her off the stretch of rim that runs into them.         |
| `data-pet-avoid`             | The `Scroll to end` button (only when shown)                                                | She walks around the button and never covers it. This matches Desktop's `scroll-to-bottom.tsx`.                                              |
| `data-pet-own`               | WorkPet's zero-height anchor and the "Your turn" bubble layer                               | The world model never reads her own UI as cover or furniture.                                                                                |

`Scroll to end` is the only `data-pet-avoid` marker, exactly as in Chats. The composer card, its footer
(Send, model picker), the narrow-viewport collapsed row and the context strip are not no-stand zones: she
walks the floor in front of the composer like in Chats, and her painted hit box may sit over those controls
while she stands there (drag her away or click around her). Marking them carved the whole floor span in front
of the composer out of her world (REQ-WORK-PET-COMPOSER-FLOOR-01).

All of these are gated on `isAtumWorkBuild && !embedded`. The standalone T3 build and side chats render
none of them. `ChatView.browser.test.tsx` asserts this ("leaks no Atum pet stage markers").

`WorkPet` itself is now a zero-height, non-caging anchor on the composer's top edge. It carries
`data-work-pet`, `data-work-pet-signal` and `data-work-pet-still`. When roaming is off, the kit uses that
anchor as her docked spot (`readPetWindowWorld(..., dock)`), the composer's top-right corner as before.

The "Your turn" bubble is portalled into the stage root inside a `pointer-events-none absolute inset-0`
layer marked `data-pet-own`. Its position comes from her painted hit box in stage-root coordinates and is
clamped inside the root. The bubble follows her on the composer perch, on the floor, or wherever she was
dropped.

## Decisions

- Right-panel walk surface: skipped. Every candidate top ledge in Work's right panel sits directly under
  its tab strip and controls, so a perch there would cover them. She already walks the floor under the
  open right panel, and can be dropped there, because the stage root spans it.
- The kit's typed facade (`apps/web/src/atum/pet-kit/index.d.ts`) now declares `readPetWindowWorld` and
  `PetWorld`, which the tests use. The `.d.ts` is not in the pet-kit provenance set.
  `pet-kit.mjs --check` still verifies 27 files.
- A resting place saved under the old strip coordinates (`atum.matrix.pet-stage-position.v1:atum%3Awork`)
  is clamped by the kit's `settlePet` to the nearest current floor or perch. No migration is needed.

## Known edge cases

- If a body-level layer is permanently painted over the workspace, the kit's `covers()` treats it as
  cover and takes that ground away. This is upstream kit behaviour and unchanged here. It now applies to
  a larger stage, so check it in the installed app.
- The bubble re-measures on each presentation-store write. Those writes happen at beats and drag moves,
  not on every frame of a walk. While Work is waiting, the kit holds her in a standing pose, so in
  practice the bubble does not lag.
