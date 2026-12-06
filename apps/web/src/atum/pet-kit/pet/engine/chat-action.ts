import type { PetCommand } from './types'

/** Portable allowlisted chat action shape (mirrors `AtumPetChatAction`). */
export type PetChatAction =
  | { action: 'sit' | 'lounge' | 'sleep' | 'jump' | 'wave' }
  | { action: 'go'; place: 'center' }

/** One allowlisted chat action, applied as a one-shot engine command. `come` is
 * already folded into `{action:'go', place:'center'}` by the provider; an unknown
 * action (never produced by the parser) is dropped rather than guessed. */
export function petChatCommand(action: PetChatAction | null | undefined): PetCommand | undefined {
  if (!action) {
    return undefined
  }

  if (action.action === 'go') {
    return { action: 'go', place: action.place }
  }

  if (
    action.action === 'sit' ||
    action.action === 'lounge' ||
    action.action === 'sleep' ||
    action.action === 'jump' ||
    action.action === 'wave'
  ) {
    return { action: action.action }
  }

  return undefined
}
