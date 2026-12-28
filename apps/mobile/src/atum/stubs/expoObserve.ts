// Atum Work graft: inert `expo-observe` (§4.2 telemetry). Nothing is sent to Expo or Axiom, and
// no global JS error handler is installed inside the Atum process.
export const Observe = {
  reportError: (_error: unknown): void => {},
  dispatchEvents: async (): Promise<void> => {},
  configure: (_config: unknown): void => {},
};

export default Observe;
