import { expect, it } from "vite-plus/test";

import stylesheet from "~/index.css?inline";
import workStylesheet from "./workShell.css?inline";

// REQ-WORK-CHATS-UNIFIED-SHELL-01 S0: the Atum build (marked by data-atum-mode) drops T3's grain and
// reads Work at Chats' 38.75rem column; standalone T3 keeps both as they were.
const root = document.documentElement;
const token = (name: string) => getComputedStyle(root).getPropertyValue(name).trim();

/** The app stylesheet on a root with only the given data attributes, until disposed. */
function installStylesheet(includeWorkShell = false): Disposable {
  const style = document.createElement("style");
  style.textContent = includeWorkShell ? `${stylesheet}\n${workStylesheet}` : stylesheet;
  document.head.append(style);
  return {
    [Symbol.dispose]: () => {
      style.remove();
      delete root.dataset.atumMode;
      delete root.dataset.chatWidth;
      delete root.dataset.themeId;
    },
  };
}

it("keeps standalone T3's grain and 46rem column", () => {
  using _style = installStylesheet(false);
  root.dataset.chatWidth = "comfortable";
  expect(token("--surface-grain")).toMatch(/^url\(/);
  expect(getComputedStyle(document.body).backgroundImage).toMatch(/^url\(/);
  expect(token("--chat-content-max-width")).toBe("46rem");
});

it("draws the Atum build flat and reads Work at 38.75rem, Code at 46rem, Wide and Full as chosen", () => {
  using _style = installStylesheet(true);
  root.dataset.chatWidth = "comfortable";
  root.dataset.atumMode = "work";
  expect(token("--surface-grain")).toBe("none");
  expect(getComputedStyle(document.body).backgroundImage).toBe("none");
  expect(token("--chat-content-max-width")).toBe("38.75rem");
  expect(token("--chat-content-min-width")).toBe("38.75rem");

  root.dataset.chatWidth = "wide";
  expect(token("--chat-content-max-width")).toBe("72rem");
  expect(token("--chat-content-min-width")).toBe("40rem");
  root.dataset.chatWidth = "full";
  expect(token("--chat-content-max-width")).toBe("100%");

  root.dataset.chatWidth = "comfortable";
  root.dataset.atumMode = "code";
  expect(token("--surface-grain")).toBe("none");
  expect(token("--chat-content-max-width")).toBe("46rem");
  expect(token("--chat-content-min-width")).toBe("40rem");

  // The branded T3 Chat preset's grain loses to the Atum build too.
  root.dataset.themeId = "t3-chat";
  expect(token("--surface-grain")).toBe("none");
});
