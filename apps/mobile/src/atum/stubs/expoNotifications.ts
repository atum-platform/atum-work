// Atum Work graft: inert `expo-notifications` (§1.4). Atum owns APNs; a second registrant would
// conflict. Permission always reads as denied, so upstream never asks for a token.
const subscription = { remove: () => {} };

const denied = {
  granted: false,
  status: "denied",
  canAskAgain: false,
  expires: "never",
  ios: { status: 0 },
} as const;

export const AndroidImportance = Object.freeze({
  UNKNOWN: 0,
  UNSPECIFIED: 1,
  NONE: 2,
  MIN: 3,
  LOW: 4,
  DEFAULT: 5,
  HIGH: 6,
  MAX: 7,
});

export async function getPermissionsAsync() {
  return denied;
}

export async function requestPermissionsAsync(_request?: unknown) {
  return denied;
}

export async function getDevicePushTokenAsync(): Promise<never> {
  throw new Error("Notifications are handled by Atum.");
}

export function addPushTokenListener(_listener: unknown) {
  return subscription;
}

export function addNotificationResponseReceivedListener(_listener: unknown) {
  return subscription;
}

export function addNotificationReceivedListener(_listener: unknown) {
  return subscription;
}

export function setNotificationHandler(_handler: unknown): void {}

export async function getLastNotificationResponseAsync() {
  return null;
}

export async function clearLastNotificationResponseAsync(): Promise<void> {}

export async function dismissAllNotificationsAsync(): Promise<void> {}

export async function getNotificationChannelAsync(_channelId: string) {
  return null;
}

export async function setNotificationChannelAsync(_channelId: string, _channel: unknown) {
  return null;
}

export type { NotificationResponse } from "expo-notifications";
