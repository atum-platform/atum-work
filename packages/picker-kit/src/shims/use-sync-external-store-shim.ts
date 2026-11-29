// use-sync-external-store/shim, for React 18+: React's own hook. The package's CommonJS build
// calls require("react"), which an ES module bundle with React external cannot do.
export { useSyncExternalStore } from "react";
