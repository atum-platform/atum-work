// Outgoing shares still work. Only the host has an incoming share extension.
export { isAvailableAsync, shareAsync } from "expo-sharing";
export type { SharingOptions, SharePayload, ResolvedSharePayload } from "expo-sharing";
export function getSharedPayloads(): never[] {
  return [];
}
export async function getResolvedSharedPayloadsAsync(): Promise<never[]> {
  return [];
}
export function clearSharedPayloads() {}
