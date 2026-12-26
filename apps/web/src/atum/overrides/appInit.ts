export * from "../../appInit";

import { startAppServices as upstreamStartAppServices } from "../../appInit";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { startWorkViewStateImport } from "../viewStateImport";

export function startAppServices() {
  const router = upstreamStartAppServices();
  startWorkViewStateImport(appAtomRegistry);
  return router;
}
