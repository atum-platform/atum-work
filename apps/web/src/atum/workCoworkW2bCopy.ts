/** React binding for the locked Work copy: follows the app language setting. */
import { useSyncExternalStore } from "react";

import { getClientSettings, subscribeClientSettings } from "~/hooks/useSettings";

import {
  formatWorkCoworkCopy,
  resolveWorkCoworkLocale,
  type WorkCoworkW2bKey,
  type WorkCoworkW2bLocale,
} from "./workCoworkW2bCopy.logic";

export * from "./workCoworkW2bCopy.logic";

function systemLanguages(): ReadonlyArray<string> {
  if (typeof window === "undefined") return [];
  const desktop = window.desktopBridge?.getPreferredSystemLanguages?.();
  return desktop && desktop.length > 0 ? desktop : navigator.languages;
}

function currentLocale(): WorkCoworkW2bLocale {
  return resolveWorkCoworkLocale(getClientSettings().language, systemLanguages());
}

export type WorkCoworkCopy = (
  key: WorkCoworkW2bKey,
  ...args: ReadonlyArray<string | number>
) => string;

export function useWorkCoworkLocale(): WorkCoworkW2bLocale {
  return useSyncExternalStore(subscribeClientSettings, currentLocale, currentLocale);
}

export function useWorkCoworkCopy(): WorkCoworkCopy {
  const locale = useWorkCoworkLocale();
  return (key, ...args) => formatWorkCoworkCopy(key, locale, ...args);
}

/** For menus built outside React (the native tab menu): the copy in the current locale. */
export function currentWorkCoworkCopy(): WorkCoworkCopy {
  const locale = currentLocale();
  return (key, ...args) => formatWorkCoworkCopy(key, locale, ...args);
}
