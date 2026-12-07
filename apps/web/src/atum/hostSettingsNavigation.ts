import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";

import type { AppRouter } from "../router";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";

/** Work settings pages Atum may open by name; only names cross the bridge, never a URL. */
const HOST_SETTINGS_PAGES = ["general", "chat", "appearance", "keybindings", "providers"] as const;
export type HostSettingsPage = (typeof HOST_SETTINGS_PAGES)[number];

export interface HostSettingsPageOptions {
  /** A provider instance on the Providers page. */
  readonly instance?: string;
  /** `'local'`: this Mac, whatever machine Work's settings last showed. */
  readonly machine?: "local";
}

const INSTANCE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

function readLocalEnvironmentId(): EnvironmentId | null {
  return appAtomRegistry.get(localEnvironmentIdAtom);
}

/**
 * Opens a Work settings page in place with the router (so T3's own search middleware runs), on an
 * explicit target. With `machine: 'local'` the page names this Mac's environment, so the retained
 * machine, project or checkout from an earlier visit cannot strand the person on another machine.
 * Resolves false for an unknown page or option, leaving the view as it was.
 */
export async function openHostSettingsPage(
  router: AppRouter,
  page: unknown,
  options: unknown,
  resolveLocalEnvironmentId: () => EnvironmentId | null = readLocalEnvironmentId,
): Promise<boolean> {
  if (typeof page !== "string" || !(HOST_SETTINGS_PAGES as readonly string[]).includes(page))
    return false;
  const opts = (options ?? {}) as Record<string, unknown>;
  if (typeof opts !== "object") return false;
  const { instance, machine } = opts;
  if (machine !== undefined && machine !== "local") return false;
  if (
    instance !== undefined &&
    (typeof instance !== "string" || !INSTANCE_ID_PATTERN.test(instance))
  )
    return false;
  if (instance !== undefined && page !== "providers") return false;

  const environmentId = machine === "local" ? resolveLocalEnvironmentId() : null;
  // Every scope axis is named, even when empty, so T3's retain middleware treats the target as
  // explicit; the environment id then becomes the machine.
  const scope =
    machine === "local"
      ? {
          project: undefined,
          checkout: undefined,
          machine: undefined,
          ...(environmentId ? { environmentId: EnvironmentId.make(environmentId) } : {}),
        }
      : {};
  if (page === "providers") {
    await router.navigate({
      to: "/settings/providers",
      search: {
        ...scope,
        ...(instance ? { instanceId: ProviderInstanceId.make(instance) } : {}),
      },
    });
    return true;
  }
  await router.navigate({
    to: `/settings/${page as Exclude<HostSettingsPage, "providers">}`,
    search: scope,
  });
  return true;
}
