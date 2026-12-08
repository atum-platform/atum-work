import { expect, it, vi } from "vite-plus/test";

import { Spinner } from "~/components/ui/spinner";
import appStylesheet from "~/index.css?inline";
import workStylesheet from "./workShell.css?inline";
import { render } from "../../test/render";

// A Work build aliases lucide-react to the Atum icon module; do the same here so the stock
// Spinner draws what the owner sees in Work. Under VITE_ATUM_WORK_BUILD the alias already
// resolves lucide-react to that module, so the original is the one to keep.
vi.mock("lucide-react", async (importOriginal) =>
  import.meta.env.VITE_ATUM_WORK_BUILD === "1"
    ? await importOriginal()
    : await import("./lucide-phosphor"),
);

function withStylesheet(): Disposable {
  // The app's utilities first, then Work's Atum-only sheet, as the Atum build loads them.
  const style = document.createElement("style");
  style.textContent = `${appStylesheet}\n${workStylesheet}`;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

function ring(container: HTMLElement) {
  const element = container.querySelector<HTMLElement>("[data-ak-spinner]");
  if (!element) throw new Error("no Kit spinner rendered");
  return { element, style: getComputedStyle(element) };
}

it("draws a Work wait as the Kit spinner: 16px ring, ink quarter, 800ms a turn", async () => {
  using _css = withStylesheet();
  await using screen = await render(<Spinner size="xs" />, { router: false });

  const { element, style } = ring(screen.container);
  expect(element.tagName).toBe("SPAN");
  expect(element.getAttribute("role")).toBe("status");
  expect(element.querySelector("svg, path")).toBeNull();
  // The call site's size-3 does not shrink it: the Kit has 16px and 22px only.
  expect(style.width).toBe("16px");
  expect(style.height).toBe("16px");
  expect(style.borderTopWidth).toBe("2px");
  expect(style.borderRadius).toBe("50%");
  expect(style.borderTopColor).toBe("rgb(59, 63, 71)");
  expect(style.borderRightColor).toBe("rgba(23, 25, 31, 0.14)");
  expect(style.animationName).toBe("ak-spin");
  expect(style.animationDuration).toBe("0.8s");
  expect(style.animationTimingFunction).toBe("linear");
});

it("takes the Kit's large size for an area wait and its dark tokens in dark mode", async () => {
  using _css = withStylesheet();
  const container = document.createElement("div");
  container.className = "dark";
  await using screen = await render(<Spinner size="lg" />, { container, router: false });

  const { style } = ring(screen.container);
  expect(style.width).toBe("22px");
  expect(style.height).toBe("22px");
  expect(style.borderTopWidth).toBe("2px");
  expect(style.borderTopColor).toBe("rgb(201, 204, 210)");
  expect(style.borderRightColor).toBe("rgba(255, 255, 255, 0.14)");
});
