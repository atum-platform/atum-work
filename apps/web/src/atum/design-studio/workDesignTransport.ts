/**
 * `work.design.editGrant`: the server's grant that renders a signed page preview for editing,
 * with the exact bytes (and their hash) every edit is bound to (plan 6.3 G-2, G-5).
 */
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import { createContext, useContext } from "react";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";

export interface WorkDesignEditGrant {
  readonly grant: string;
  readonly sourceSha256: string;
  readonly bytes: Uint8Array;
}

export interface WorkDesignTransport {
  /** Rejects when the page cannot be edited (not a page preview, too large, not UTF-8). */
  readonly editGrant: (input: {
    readonly environmentId: EnvironmentId;
    readonly src: string;
  }) => Promise<WorkDesignEditGrant>;
}

let command: ReturnType<typeof makeCommand> | undefined;
function makeCommand() {
  return createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:work:design-edit-grant",
    tag: WS_METHODS.workDesignEditGrant,
  });
}

export const liveWorkDesignTransport: WorkDesignTransport = {
  editGrant: async ({ environmentId, src }) => {
    command ??= makeCommand();
    const result = await runAtomCommand(
      appAtomRegistry,
      command,
      { environmentId, input: { src } },
      { reportFailure: false, reportDefect: false },
    );
    if (result._tag !== "Success") throw new Error("This page cannot be opened for editing.");
    return {
      grant: result.value.grant,
      sourceSha256: result.value.sourceSha256,
      bytes: Uint8Array.from(atob(result.value.contentsBase64), (char) => char.charCodeAt(0)),
    };
  },
};

export const WorkDesignTransportContext =
  createContext<WorkDesignTransport>(liveWorkDesignTransport);

export function useWorkDesignTransport(): WorkDesignTransport {
  return useContext(WorkDesignTransportContext);
}

/** The edit rendering of a preview URL: the same signed URL, plus the intent and its grant. */
export function workDesignEditSrc(previewSrc: string, grant: string): string {
  const separator = previewSrc.includes("?") ? "&" : "?";
  return `${previewSrc}${separator}atum-render=file-edit&atum-edit-grant=${encodeURIComponent(grant)}`;
}
