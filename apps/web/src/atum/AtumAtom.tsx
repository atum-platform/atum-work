import { cn } from "~/lib/utils";

/**
 * The assistant at work (Kit STYLE.md §10), ported from atum-desktop
 * apps/desktop/src/components/brand/atum-atom.tsx; `.atum-atom` in src/atum/workShell.css has its values.
 * App waits stay the Kit spinner (§12). Decorative: the words beside it say what is happening.
 */
export function AtumAtom({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn("atum-atom", className)} data-atum-atom="">
      <svg aria-hidden className="atum-atom-orbit" fill="none" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r="10.5" />
      </svg>
      <i className="atum-atom-nucleus" />
      <span className="atum-atom-track">
        <i className="atum-atom-electron" />
      </span>
    </span>
  );
}
