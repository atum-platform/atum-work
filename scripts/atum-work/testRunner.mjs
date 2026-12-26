// The Work workflow runs node --test directly. The scripts package uses Vitest.
import * as NodeTest from "node:test";

export const test = process.env.VITEST ? (await import("vite-plus/test")).test : NodeTest.test;

export function afterTest(context, cleanup) {
  if (process.env.VITEST) context.onTestFinished(cleanup);
  else context.after(cleanup);
}
