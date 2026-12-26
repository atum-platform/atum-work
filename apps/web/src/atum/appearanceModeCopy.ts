import { type useGT } from "gt-react";

export function appearanceModeCopy(
  mode: "system" | "light" | "dark",
  gt: ReturnType<typeof useGT>,
  atumWorkBuild = import.meta.env.VITE_ATUM_WORK_BUILD === "1",
): { readonly label: string; readonly ariaLabel: string } {
  if (mode === "light") return { label: gt`Light`, ariaLabel: gt`Use light mode` };
  if (mode === "dark") return { label: gt`Dark`, ariaLabel: gt`Use dark mode` };
  return atumWorkBuild
    ? { label: gt`Follow Atum`, ariaLabel: gt`Follow Atum's appearance` }
    : { label: gt`System`, ariaLabel: gt`Follow the system appearance` };
}
