// Atum Work graft: inert `@clerk/*` (T3 Connect sign-in is standalone-only, §1.4). Upstream is
// already inert without cloud config (`publicConfig.ts`, `CloudAuthProvider.tsx`); this keeps the
// packages and their native SDK out of the bundle. The account is always signed out.
import type { ReactNode } from "react";

const signedOut = {
  isLoaded: true,
  isSignedIn: false,
  userId: null,
  sessionId: null,
  orgId: null,
  getToken: async (): Promise<string | null> => null,
  signOut: async (): Promise<void> => {},
} as const;

// oxlint-disable-next-line t3code/no-hookless-use-function -- Inert graft stand-in for the aliased hook; the name is the module's API.
export function useAuth(_options?: unknown) {
  return signedOut;
}

// oxlint-disable-next-line t3code/no-hookless-use-function -- Inert graft stand-in for the aliased hook; the name is the module's API.
export function useUser() {
  return { isLoaded: true, isSignedIn: false, user: null } as const;
}

export function ClerkProvider(props: { readonly children?: ReactNode }) {
  return props.children ?? null;
}

export function getClerkInstance(_options?: unknown): never {
  throw new Error("Connect is not available in Atum.");
}

export const resourceCache = undefined;
export const tokenCache = undefined;

export function AuthView(_props: unknown) {
  return null;
}

export function UserProfileView(_props: unknown) {
  return null;
}

export type UserProfileCustomPage = never;
