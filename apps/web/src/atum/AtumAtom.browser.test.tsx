import { cdp } from "vite-plus/test/browser";
import { expect, it } from "vite-plus/test";

import appStylesheet from "~/index.css?inline";
import workStylesheet from "./workShell.css?inline";
import { render } from "../../test/render";
import { AtumAtom } from "./AtumAtom";

// Values from the desktop's agent chats: atum-desktop apps/desktop/src/components/brand/atum-atom.css,
// drawn by matrix/typing-indicator.tsx as `ak-icon` (18px) in `--ak-ink-2`.

function withStylesheet(): Disposable {
  // The app's utilities first, then Work's Atum-only sheet, as the Atum build loads them.
  const style = document.createElement("style");
  style.textContent = `${appStylesheet}\n${workStylesheet}`;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

function atom(container: HTMLElement) {
  const element = container.querySelector<HTMLElement>("[data-atum-atom]");
  if (!element) throw new Error("no Atum atom rendered");
  const part = (selector: string) => {
    const node = element.querySelector<HTMLElement | SVGElement>(selector);
    if (!node) throw new Error(`atom has no ${selector}`);
    return getComputedStyle(node);
  };
  return { element, style: getComputedStyle(element), part };
}

it("draws the desktop's atom: 18px, ink-2 orbit, nucleus and one electron turning every 1.6s", async () => {
  using _css = withStylesheet();
  await using screen = await render(<AtumAtom className="size-3 text-destructive" />, {
    router: false,
  });

  const { element, style, part } = atom(screen.container);
  expect(element.getAttribute("aria-hidden")).toBe("true");
  expect(element.querySelectorAll(".atum-atom-track > .atum-atom-electron")).toHaveLength(1);
  // A call site's size or colour does not drift it from the Kit.
  expect(style.width).toBe("18px");
  expect(style.height).toBe("18px");
  expect(style.color).toBe("rgb(59, 63, 71)");
  const orbit = part(".atum-atom-orbit circle");
  expect(orbit.strokeOpacity).toBe("0.55");
  expect(orbit.strokeWidth).toBe("1px");
  // 15% of 18px, snapped to layout units.
  expect(Number.parseFloat(part(".atum-atom-nucleus").width)).toBeCloseTo(2.7, 1);
  const track = part(".atum-atom-track");
  expect(track.animationName).toBe("atum-atom-orbit");
  expect(track.animationDuration).toBe("1.6s");
  expect(track.animationTimingFunction).toBe("linear");
});

it("takes the dark ink in dark mode", async () => {
  using _css = withStylesheet();
  const container = document.createElement("div");
  container.className = "dark";
  await using screen = await render(<AtumAtom />, { container, router: false });

  expect(atom(screen.container).style.color).toBe("rgb(201, 204, 210)");
});

it("rests the electron under Reduce Motion", async () => {
  using _css = withStylesheet();
  const session = cdp();
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  try {
    await using screen = await render(<AtumAtom />, { router: false });
    const track = atom(screen.container).part(".atum-atom-track");
    expect(track.animationName).toBe("none");
    // rotate(-45deg)
    expect(track.transform).toMatch(
      /^matrix\(0\.7071\d*, -0\.7071\d*, 0\.7071\d*, 0\.7071\d*, 0, 0\)$/,
    );
  } finally {
    await session.send("Emulation.setEmulatedMedia", { features: [] });
  }
});
