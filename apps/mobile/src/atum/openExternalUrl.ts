/**
 * Graft replacement for `src/lib/openExternalUrl.ts` (plan §4.2): same exports, but every link goes
 * to the host as `link.open` for Atum's LinkPolicy. `true` means the policy received it.
 */
import * as Schema from "effect/Schema";

export const ATUM_EXTERNAL_URL_TARGETS = [
  "file-preview",
  "markdown-link",
  "pull-request",
  "provider-auth",
  "mcp-app",
  "secret-request",
  "external-link",
] as const;

const ExternalUrlTarget = Schema.Literals(ATUM_EXTERNAL_URL_TARGETS);

export type ExternalUrlTarget = typeof ExternalUrlTarget.Type;

export class ExternalUrlOpenError extends Schema.TaggedError<ExternalUrlOpenError>()(
  "ExternalUrlOpenError",
  {
    target: ExternalUrlTarget,
    scheme: Schema.String,
    host: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to open ${this.target} URL with the ${this.scheme} scheme.`;
  }
}

export interface AtumLinkOpenMessage {
  readonly op: "link.open";
  readonly generation: number;
  readonly url: string;
  readonly target: ExternalUrlTarget;
}

export interface AtumLinkOpener {
  readonly send: (message: AtumLinkOpenMessage) => void;
  readonly getGeneration: () => number;
}

/** Longer URLs are refused before they reach the bridge. */
export const ATUM_LINK_MAX_LENGTH = 8_192;

let boundOpener: AtumLinkOpener | null = null;

/** Called once by `index.atum.ts` with the host bridge transport. Returns an unbind function. */
export function bindAtumLinkOpener(opener: AtumLinkOpener): () => void {
  boundOpener = opener;
  return () => {
    if (boundOpener === opener) boundOpener = null;
  };
}

const isExternalUrlTarget = Schema.is(ExternalUrlTarget);

export async function tryOpenExternalUrl(
  url: string,
  target: ExternalUrlTarget = "external-link",
): Promise<boolean> {
  const safeTarget: ExternalUrlTarget = isExternalUrlTarget(target) ? target : "external-link";
  try {
    if (typeof url !== "string" || url.length === 0 || url.length > ATUM_LINK_MAX_LENGTH) {
      throw new Error("The link is empty or too long.");
    }
    const opener = boundOpener;
    if (opener === null) throw new Error("Atum's link handler is not bound.");
    opener.send({ op: "link.open", generation: opener.getGeneration(), url, target: safeTarget });
    return true;
  } catch (cause) {
    const error = new ExternalUrlOpenError({
      target: safeTarget,
      scheme:
        typeof url === "string"
          ? (/^(https?|mailto|tel):/i.exec(url)?.[1]?.toLowerCase() ?? "unknown")
          : "unknown",
      cause,
    });
    // No host, URL, exception or stack. Signed links and per-peer origins are private.
    console.error(error.message, {
      _tag: error._tag,
      target: error.target,
      scheme: error.scheme,
    });
    return false;
  }
}

/**
 * For a link in rendered text, such as a pull request body: web, mail and phone links only.
 */
export async function tryOpenWebLink(
  url: string,
  target: ExternalUrlTarget = "external-link",
): Promise<boolean> {
  return /^(?:https?|mailto|tel):/i.test(url) && (await tryOpenExternalUrl(url, target));
}
