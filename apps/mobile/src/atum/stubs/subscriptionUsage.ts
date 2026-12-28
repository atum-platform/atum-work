// Atum Work graft (§3.1 subscription usage row): no usage polling and no usage widget inside
// Atum. Replaces `widgets/SubscriptionUsageCoordinator` and `widgets/useSubscriptionUsage`.
export function installSubscriptionUsageRefresh(): () => void {
  return () => {};
}

export function SubscriptionUsageCoordinator() {
  return null;
}
