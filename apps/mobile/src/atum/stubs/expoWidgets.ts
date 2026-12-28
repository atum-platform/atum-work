// Atum Work graft: inert `expo-widgets` (§1.4). Atum has its own widget extension; nothing here
// reaches WidgetKit or ActivityKit. Upstream also guards each publish behind the native module.
const subscription = { remove: () => {} };

class InertWidget {
  reload(): void {}
  updateTimeline(_entries: unknown[]): void {}
  updateSnapshot(_props: unknown): void {}
  async getTimeline(): Promise<never[]> {
    return [];
  }
  setConfigurationParameterEnum(_name: string, _options?: unknown[]): void {}
}

class InertLiveActivity {
  getId(): string {
    return "";
  }
  async update(_props: unknown, _staleDate?: Date): Promise<void> {}
  async end(_policy?: unknown, _props?: unknown, _contentDate?: Date): Promise<void> {}
  async getPushToken(): Promise<string | null> {
    return null;
  }
  addPushTokenListener(_listener: unknown) {
    return subscription;
  }
}

class InertLiveActivityFactory {
  start(_props: unknown, _url?: string, _staleDate?: Date): InertLiveActivity {
    return new InertLiveActivity();
  }
  getInstances(): InertLiveActivity[] {
    return [];
  }
  dismissEnded(): void {}
}

export function createWidget(_name: string, _layout: unknown, _initialProps?: unknown) {
  return new InertWidget();
}

export function createLiveActivity(_name: string, _layout: unknown) {
  return new InertLiveActivityFactory();
}

export function addUserInteractionListener(_listener: unknown) {
  return subscription;
}

export function addPushToStartTokenListener(_listener: unknown) {
  return subscription;
}

export function after(date: Date) {
  return { after: date };
}

export const widgetsDirectory = "";
export { InertLiveActivity as LiveActivity, InertWidget as Widget };
