import {
  type MouseEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { createPortal } from 'react-dom'

export interface PetAction {
  id: string
  label: string
  disabled?: boolean
  run(): void
}

export interface PetMenuProps {
  actions: readonly PetAction[]
  children: ReactNode
  onOpenChange?(open: boolean): void
}

export interface PetActionsProps {
  actions: readonly PetAction[]
}

const VIEWPORT_MARGIN = 8
const FALLBACK_MENU_WIDTH = 220
const FALLBACK_ITEM_HEIGHT = 28
const FALLBACK_MENU_PADDING = 12

/** Flip left/up when near the viewport edge and clamp inside `[margin, viewport - size - margin]`. */
export function clampMenuPosition(
  anchor: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = VIEWPORT_MARGIN
): { left: number; top: number } {
  const rawLeft = anchor.x + size.width + margin > viewport.width ? anchor.x - size.width : anchor.x
  const maxLeft = Math.max(margin, viewport.width - size.width - margin)
  const left = Math.max(margin, Math.min(rawLeft, maxLeft))

  const rawTop = anchor.y + size.height + margin > viewport.height ? anchor.y - size.height : anchor.y
  const maxTop = Math.max(margin, viewport.height - size.height - margin)
  const top = Math.max(margin, Math.min(rawTop, maxTop))

  return { left, top }
}

/** Portable browser context menu for the pet stage (Atum Kit glass menu, zero host UI dependencies). */
export function PetMenu({ actions, children, onOpenChange }: PetMenuProps) {
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  const triggerRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const restoreFocusRef = useRef<HTMLElement | null>(null)
  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange

  const openAt = (x: number, y: number, restoreTarget: HTMLElement | null) => {
    restoreFocusRef.current = restoreTarget

    const viewport =
      typeof window === 'undefined'
        ? { width: 1024, height: 768 }
        : { width: window.innerWidth, height: window.innerHeight }

    const estimated = {
      width: FALLBACK_MENU_WIDTH,
      height: actions.length * FALLBACK_ITEM_HEIGHT + FALLBACK_MENU_PADDING
    }

    setPosition(clampMenuPosition({ x, y }, estimated, viewport))
    setAnchor({ x, y })
    onOpenChangeRef.current?.(true)
  }

  const close = (restoreFocus = false) => {
    const target = restoreFocus ? restoreFocusRef.current : null

    setAnchor(current => {
      if (current !== null) {
        onOpenChangeRef.current?.(false)
      }

      return null
    })
    setPosition(null)

    if (target && target.isConnected) {
      target.focus()
    }
  }

  const handleContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    if (actions.length === 0) {
      return
    }

    event.preventDefault()
    const active = typeof window !== 'undefined' ? window.document.activeElement : null

    const restoreTarget =
      event.target instanceof HTMLElement
        ? event.target
        : active instanceof HTMLElement
          ? active
          : null

    openAt(event.clientX, event.clientY, restoreTarget)
  }

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (actions.length === 0) {
      return
    }

    const isContextKey = event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')

    if (!isContextKey) {
      return
    }

    event.preventDefault()

    const targetEl =
      event.target instanceof HTMLElement
        ? event.target
        : triggerRef.current?.firstElementChild instanceof HTMLElement
          ? triggerRef.current.firstElementChild
          : null

    const rect = targetEl?.getBoundingClientRect()
    const x = rect ? rect.left + rect.width / 2 : VIEWPORT_MARGIN
    const y = rect ? rect.top + rect.height / 2 : VIEWPORT_MARGIN

    openAt(x, y, targetEl)
  }

  useLayoutEffect(() => {
    if (!anchor || !menuRef.current || typeof window === 'undefined') {
      return
    }

    const rect = menuRef.current.getBoundingClientRect()
    const width = rect.width || menuRef.current.offsetWidth || FALLBACK_MENU_WIDTH

    const height =
      rect.height ||
      menuRef.current.offsetHeight ||
      actions.length * FALLBACK_ITEM_HEIGHT + FALLBACK_MENU_PADDING

    setPosition(
      clampMenuPosition(anchor, { width, height }, { width: window.innerWidth, height: window.innerHeight })
    )
  }, [anchor, actions.length])

  useEffect(() => {
    if (!anchor) {
      return
    }

    const firstEnabled = actions.findIndex(action => !action.disabled)

    if (firstEnabled >= 0) {
      itemRefs.current[firstEnabled]?.focus()
    } else {
      menuRef.current?.focus()
    }

    const focusEnabled = (index: number) => {
      itemRefs.current[index]?.focus()
    }

    const enabledIndices = () =>
      actions.reduce<number[]>((indices, action, index) => {
        if (!action.disabled) {
          indices.push(index)
        }

        return indices
      }, [])

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        close(true)

        return
      }

      if (event.key === 'Tab') {
        close(true)

        return
      }

      const enabled = enabledIndices()

      if (enabled.length === 0) {
        return
      }

      const currentIndex = itemRefs.current.findIndex(el => el === window.document.activeElement)
      const currentEnabledPos = enabled.indexOf(currentIndex)

      if (event.key === 'ArrowDown') {
        event.preventDefault()
        const nextPos = currentEnabledPos < 0 ? 0 : (currentEnabledPos + 1) % enabled.length
        focusEnabled(enabled[nextPos]!)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        const prevPos = currentEnabledPos <= 0 ? enabled.length - 1 : currentEnabledPos - 1
        focusEnabled(enabled[prevPos]!)
      } else if (event.key === 'Home') {
        event.preventDefault()
        focusEnabled(enabled[0]!)
      } else if (event.key === 'End') {
        event.preventDefault()
        focusEnabled(enabled[enabled.length - 1]!)
      }
    }

    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) {
        return
      }

      close(false)
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onPointerDown, { capture: true })

    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onPointerDown, { capture: true })
    }
  }, [anchor, actions])

  const maxHeight = typeof window === 'undefined' ? undefined : Math.max(80, window.innerHeight - VIEWPORT_MARGIN * 2)

  return (
    <>
      <div
        className="contents"
        onContextMenu={handleContextMenu}
        onKeyDown={handleTriggerKeyDown}
        ref={triggerRef}
      >
        {children}
      </div>
      {anchor && position && typeof window !== 'undefined' && window.document.body
        ? createPortal(
            <div
              className="ak-menu ak-glass"
              data-pet-own
              ref={menuRef}
              role="menu"
              style={{
                left: position.left,
                maxHeight,
                overflowY: 'auto',
                position: 'fixed',
                top: position.top,
                zIndex: 50
              }}
              tabIndex={-1}
            >
              {actions.map((action, index) => (
                <button
                  aria-disabled={action.disabled ? 'true' : undefined}
                  className="ak-menu-item"
                  disabled={action.disabled}
                  key={action.id}
                  onClick={() => {
                    if (action.disabled) {
                      return
                    }

                    close(false)
                    action.run()
                  }}
                  ref={element => {
                    itemRefs.current[index] = element
                  }}
                  role="menuitem"
                  tabIndex={-1}
                  type="button"
                >
                  {action.label}
                </button>
              ))}
            </div>,
            window.document.body
          )
        : null}
    </>
  )
}

/** Keyboard-accessible button grid sharing the exact same action list as `PetMenu`. */
export function PetActions({ actions }: PetActionsProps) {
  return (
    <div style={{ display: 'grid', gap: 4, gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
      {actions.map(action => (
        <button
          className="ak-btn ak-btn--plain ak-btn--sm"
          disabled={action.disabled}
          key={action.id}
          onClick={action.run}
          type="button"
        >
          {action.label}
        </button>
      ))}
    </div>
  )
}
