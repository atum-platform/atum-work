import { type ReactNode, useEffect, useRef } from 'react'

export interface PetPopoverProps {
  open: boolean
  onOpenChange(open: boolean): void
  children: ReactNode
  className?: string
}

/** Portable floating popover container for pet controls (Atum Kit glass surface, zero host dependencies). */
export function PetPopover({ open, onOpenChange, children, className }: PetPopoverProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange

  useEffect(() => {
    if (!open) {
      return
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onOpenChangeRef.current(false)
      }
    }

    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && panelRef.current?.contains(event.target)) {
        return
      }

      onOpenChangeRef.current(false)
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onPointerDown, { capture: true })

    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onPointerDown, { capture: true })
    }
  }, [open])

  if (!open) {
    return null
  }

  const classes = ['ak-popover ak-glass', className].filter(Boolean).join(' ')

  return (
    <div className={classes} data-pet-own ref={panelRef} role="dialog">
      {children}
    </div>
  )
}
