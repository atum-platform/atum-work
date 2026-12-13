/** React binding for the locked W3 studio copy: follows the app language like the W2b copy. */
import { formatWorkCoworkW3Copy, type WorkCoworkW3Key } from "./workCoworkW3Copy.logic";
import { useWorkCoworkLocale } from "./workCoworkW2bCopy";

export * from "./workCoworkW3Copy.logic";

export type WorkCoworkW3Copy = (
  key: WorkCoworkW3Key,
  ...args: ReadonlyArray<string | number>
) => string;

export function useWorkCoworkW3Copy(): WorkCoworkW3Copy {
  const locale = useWorkCoworkLocale();
  return (key, ...args) => formatWorkCoworkW3Copy(key, locale, ...args);
}
