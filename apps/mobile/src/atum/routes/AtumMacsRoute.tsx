// Tier 2 (plan §3.1): every T3 "Add environment" route (`ConnectionsNew`, `Welcome`) lands on
// the account's own Macs in calm, locked states. No address field, code entry, QR or camera.
// Refresh re-reads the Macs; Reconnect asks native for one user-tapped exchange.
// `AtumMacsContent` is the same list inline, for the Work root while no Mac is connected.
import { useNavigation, useRoute } from "@react-navigation/native";
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ScrollView, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { ATUM_MOBILE_GRAFT_EN_COPY as copy } from "../copy";
import { type AtumGraftRuntime, useAtumGraftRuntime } from "../graftRuntime";
import { type AtumMacRow, presentAtumMacsScreen } from "../macsPresentation";
import { EMPTY_ATUM_MOBILE_PEERS_SNAPSHOT } from "../peers.logic";

const EMPTY_STATES = new Map();
const REFRESH_KEY = "refresh";

/** The engine mutates its per-Mac state in place; a revision counter makes each change a render. */
function useEngineRevision(runtime: AtumGraftRuntime | null): number {
  const revision = useRef(0);
  const subscribe = useCallback(
    (listener: () => void) => {
      if (runtime === null) return () => undefined;
      const changed = () => {
        revision.current += 1;
        listener();
      };
      const unsubscribe = runtime.engine.subscribe(changed);
      // The engine may have moved on between this render and its subscription.
      changed();
      return unsubscribe;
    },
    [runtime],
  );
  return useSyncExternalStore(subscribe, () => revision.current);
}

/**
 * The engine as one immutable value per revision. React Compiler memoizes by reference, so a render
 * that read the engine's in-place state directly would keep showing the first answer it got.
 */
function readEngine(runtime: AtumGraftRuntime | null, _revision: number) {
  const engine = runtime?.engine;
  return {
    snapshot: engine?.getSnapshot() ?? EMPTY_ATUM_MOBILE_PEERS_SNAPSHOT,
    peerStates: engine ? new Map(engine.getPeerStates()) : EMPTY_STATES,
    loaded: engine?.hasLoadedSnapshot() ?? false,
    bootstrapping: engine?.isBootstrapping() ?? false,
  };
}

function MacRow(props: {
  readonly row: AtumMacRow;
  readonly busy: boolean;
  readonly onAction: (row: AtumMacRow) => void;
}) {
  const { row } = props;
  return (
    <View className="gap-1.5 px-4 py-3" accessibilityLabel={`${row.displayName}, ${row.badge}`}>
      <View className="flex-row items-center justify-between gap-3">
        <Text textRole="body" className="min-w-0 flex-1 font-t3-medium text-foreground">
          {row.displayName}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {row.badge}
        </Text>
      </View>
      {row.title !== null ? (
        <Text textRole="footnote" className="font-t3-medium text-foreground">
          {row.title}
        </Text>
      ) : null}
      {row.body !== null ? (
        <Text textRole="footnote" className="leading-normal text-foreground-muted">
          {row.body}
        </Text>
      ) : null}
      {row.diagnostic !== null ? (
        <Text textRole="caption" selectable className="font-mono text-foreground-muted">
          {row.diagnostic}
        </Text>
      ) : null}
      {row.action !== null && row.actionLabel !== null ? (
        <View className="flex-row pt-1">
          <Button
            label={row.actionLabel}
            size="compact"
            tone={row.action === "reconnect" ? "primary" : "secondary"}
            loading={props.busy}
            disabled={props.busy}
            onPress={() => props.onAction(row)}
          />
        </View>
      ) : null}
    </View>
  );
}

const NO_KEYS: ReadonlySet<string> = new Set();

/** The account's Macs and the taps on them, shared by the routes and the inline view. */
function useAtumMacs(runtime: AtumGraftRuntime | null, phoneOffline: boolean) {
  const engine = readEngine(runtime, useEngineRevision(runtime));
  // One entry per running action, so each button follows its own Mac until native settles.
  const [busy, setBusy] = useState(NO_KEYS);
  const model = presentAtumMacsScreen({
    snapshot: engine.snapshot,
    peerStates: engine.peerStates,
    phoneOffline,
    // A successful read replaces the initial sentinel even when the account has no Macs.
    readFailed: engine.loaded && engine.snapshot === EMPTY_ATUM_MOBILE_PEERS_SNAPSHOT,
  });
  const loading = !engine.loaded || (engine.bootstrapping && busy.size === 0);
  const loadingLabel = loading
    ? engine.snapshot.peers.length > 0
      ? copy.reconnecting
      : copy.loading
    : null;

  const perform = (key: string, work: () => Promise<void>) => {
    if (busy.has(key)) return;
    setBusy((keys) => new Set(keys).add(key));
    // Every failure is already presented as a closed per-Mac state by the engine.
    void Promise.resolve()
      .then(work)
      .catch(() => undefined)
      .finally(() => setBusy((keys) => new Set([...keys].filter((entry) => entry !== key))));
  };
  const refresh = () => {
    if (runtime !== null) perform(REFRESH_KEY, runtime.refresh);
  };
  const onAction = (row: AtumMacRow) => {
    if (runtime === null) return;
    if (row.action === "reconnect")
      perform(row.deviceServiceId, () => runtime.reconnect(row.deviceServiceId));
    else if (row.action === "try_again" && row.environmentId !== null) {
      const environmentId = row.environmentId;
      perform(row.deviceServiceId, () => runtime.retry(environmentId));
    } else perform(row.deviceServiceId, runtime.refresh);
  };
  return { loadingLabel, model, busy, refresh, onAction };
}

function MacsLoading({ label }: { readonly label: string }) {
  return (
    <View className="items-center gap-3">
      <AppActivityIndicator colorClassName="accent-icon-muted" />
      <Text textRole="body" className="text-foreground-muted">
        {label}
      </Text>
    </View>
  );
}

function MacsList({ macs }: { readonly macs: ReturnType<typeof useAtumMacs> }) {
  const { model, busy, refresh, onAction } = macs;
  return (
    <>
      {model.notice !== null ? (
        <EmptyState
          variant="plain"
          title={model.notice.title}
          detail={model.notice.body}
          action={
            <Button
              tone="primary"
              label={model.notice.actionLabel}
              loading={busy.has(REFRESH_KEY)}
              onPress={refresh}
            />
          }
        />
      ) : null}
      {model.rows.length > 0 ? (
        <ListSection title={model.sectionTitle}>
          {model.rows.map((row) => (
            <MacRow
              key={row.deviceServiceId}
              row={row}
              busy={busy.has(row.deviceServiceId)}
              onAction={onAction}
            />
          ))}
        </ListSection>
      ) : null}
      {model.rows.length > 0 ? (
        <View className="flex-row justify-center">
          <Button
            label={model.refreshLabel}
            tone="text"
            loading={busy.has(REFRESH_KEY)}
            disabled={busy.size > 0}
            onPress={refresh}
          />
        </View>
      ) : null}
    </>
  );
}

export interface AtumMacsContentProps {
  /** What covers this view's edges; the caller knows which header, tab bar and column it is in. */
  readonly insets: {
    readonly top: number;
    readonly bottom: number;
    readonly left?: number;
    readonly right?: number;
  };
  readonly phoneOffline?: boolean;
  /** T3 is still reading its saved connections, so whether a Mac is connected is not known yet. */
  readonly loadingConnections?: boolean;
}

/** The account's Macs inside another screen: a calm wait while they pair, then the list. */
export function AtumMacsContent(props: AtumMacsContentProps) {
  const runtime = useAtumGraftRuntime();
  const macs = useAtumMacs(runtime, props.phoneOffline ?? false);
  const { model } = macs;
  const { top, bottom, left = 0, right = 0 } = props.insets;
  const loadingLabel = props.loadingConnections ? copy.loading : macs.loadingLabel;

  if (loadingLabel !== null)
    return (
      <View
        className="flex-1 items-center justify-center gap-3"
        style={{ paddingTop: top, paddingBottom: bottom, paddingLeft: left, paddingRight: right }}
      >
        <MacsLoading label={loadingLabel} />
      </View>
    );

  return (
    <ScrollView
      className="flex-1"
      // The caller's insets already hold the host's header, which UIKit does not know about.
      contentInsetAdjustmentBehavior="never"
      contentContainerClassName={
        model.rows.length === 0 ? "grow justify-center gap-4" : "grow gap-4"
      }
      contentContainerStyle={{
        paddingTop: top + 16,
        paddingBottom: bottom + 16,
        paddingLeft: left + 20,
        paddingRight: right + 20,
      }}
    >
      <MacsList macs={macs} />
    </ScrollView>
  );
}

export function AtumMacsRouteScreen(_props: unknown) {
  const navigation = useNavigation();
  const route = useRoute();
  const runtime = useAtumGraftRuntime();
  const macs = useAtumMacs(runtime, false);

  // T3 titles these routes "Add Environment"; inside Atum they list the account's Macs.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the router's native header title in step with this aliased route while mounted
  useLayoutEffect(() => {
    navigation.setOptions({ title: copy.yourMacs, headerTitle: copy.yourMacs });
  }, [navigation]);

  return (
    <ScrollView
      className="flex-1 bg-screen"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="gap-4 px-5 pt-4 pb-8"
    >
      {route.name === "Welcome" && navigation.canGoBack() ? (
        <View className="flex-row justify-end">
          <Button label={copy.close} tone="text" onPress={() => navigation.goBack()} />
        </View>
      ) : null}
      {macs.loadingLabel !== null ? (
        <MacsLoading label={macs.loadingLabel} />
      ) : (
        <MacsList macs={macs} />
      )}
    </ScrollView>
  );
}

export const ConnectionsNewRouteScreen = AtumMacsRouteScreen;
export const WelcomeRouteScreen = AtumMacsRouteScreen;
