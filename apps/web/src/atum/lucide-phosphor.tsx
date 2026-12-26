// Shared runtime primitives for Atum's Phosphor-backed Lucide icon shim (Phosphor MIT).
// All 300+ named icon exports are generated virtually by `apps/web/vite/atumIcons.mjs`
// from `atum-icon-map.json` + `phosphor-icons.json` so Vite tree-shakes unused icons without
// checking in a multi-thousand-line generated TSX file.
import { forwardRef, type HTMLAttributes, type Ref, type SVGProps } from "react";
export {
  createLucideIcon,
  type IconNode,
  type LucideIcon,
  type LucideProps,
} from "lucide-react/dist/esm/lucide-react.js";

export type AtumIconProps = SVGProps<SVGSVGElement> & {
  size?: string | number;
  strokeWidth?: string | number;
  absoluteStrokeWidth?: boolean;
};

export function icon(name: string, paths: ReadonlyArray<string>, mirror = false) {
  const Icon = forwardRef<SVGSVGElement, AtumIconProps>(
    (
      {
        size = 24,
        strokeWidth: _stroke,
        absoluteStrokeWidth: _absolute,
        style,
        children,
        ...props
      },
      ref,
    ) => (
      <svg
        ref={ref}
        width={size}
        height={size}
        viewBox="0 0 256 256"
        fill="currentColor"
        aria-hidden="true"
        {...props}
        style={{ ...style, minWidth: 16, minHeight: 16 }}
      >
        <g transform={mirror ? "translate(256 0) scale(-1 1)" : undefined}>
          {paths.map((d) => (
            <path key={d} d={d} />
          ))}
        </g>
        {children}
      </svg>
    ),
  );
  Icon.displayName = name;
  return Icon;
}

// The Atum Kit spinner (.ak-spinner in workShell.css): a 2px ring in --ak-line-2 with its top
// quarter in --ak-ink-2, one turn per 800ms, 16px (22px with ak-spinner--lg).
export function kitSpinner(name: string) {
  const Spinner = forwardRef<SVGSVGElement, AtumIconProps>(
    (
      {
        size: _size,
        strokeWidth: _stroke,
        absoluteStrokeWidth: _absolute,
        children: _children,
        className,
        ...props
      },
      ref,
    ) => (
      <span
        ref={ref as unknown as Ref<HTMLSpanElement>}
        aria-hidden="true"
        data-ak-spinner=""
        {...(props as unknown as HTMLAttributes<HTMLSpanElement>)}
        className={className ? `ak-spinner ${className}` : "ak-spinner"}
      />
    ),
  );
  Spinner.displayName = name;
  return Spinner;
}

export const LoaderCircle = kitSpinner("LoaderCircle");
export const LoaderCircleIcon = LoaderCircle;
