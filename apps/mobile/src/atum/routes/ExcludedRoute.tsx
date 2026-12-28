// Atum Work graft tier 2 (plan §3.1): screen modules of standalone-only routes. The route names
// stay registered in `Stack.tsx`, so every `navigate(...)` (a settings search hit, a keyboard
// command, a stale link) lands here and the screen pops itself. Nothing renders voice settings,
// usage pages, T3 account or notification settings, navigation tabs or appearance mode.
import { useNavigation, useNavigationState, useRoute } from "@react-navigation/native";
import { useEffect } from "react";

export function ExcludedRouteScreen(_props: unknown) {
  const navigation = useNavigation();
  const route = useRoute();
  // Rendered inline inside another screen (a workspace tab), it is not the top route: do nothing.
  const onTop = useNavigationState((state) => state.routes[state.index]?.key === route.key);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pops this placeholder off the native stack (router) on mount
  useEffect(() => {
    if (onTop && navigation.canGoBack()) navigation.goBack();
  }, [navigation, onTop]);
  return null;
}

/** Inline sections of excluded modules render nothing. */
function ExcludedSection(_props: unknown) {
  return null;
}

export const SettingsVoiceRouteScreen = ExcludedRouteScreen;
export const SettingsVoiceAdvancedRouteScreen = ExcludedRouteScreen;
export const SettingsVoiceModelsRouteScreen = ExcludedRouteScreen;
export const SettingsAppearanceRouteScreen = ExcludedRouteScreen;
export const SettingsNavigationRouteScreen = ExcludedRouteScreen;
export const SettingsNotificationsRouteScreen = ExcludedRouteScreen;
export const SettingsAuthRouteScreen = ExcludedRouteScreen;
export const ConnectOnboardingRouteScreen = ExcludedRouteScreen;
export const UsageRouteScreen = ExcludedRouteScreen;
export const UsageLimitAccountScreen = ExcludedRouteScreen;
export const UsageLimitsSection = ExcludedSection;
