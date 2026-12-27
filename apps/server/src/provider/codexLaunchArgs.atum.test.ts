import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import {
  CODEX_UNATTENDED_APP_SERVER_CONFIG,
  codexUnattendedAppServerArgs,
} from "./codexUnattendedLaunchArgs.ts";

describe("codexUnattendedAppServerArgs", () => {
  it("hardens unattended app-server launches without user launch args", () => {
    const args = codexUnattendedAppServerArgs();
    NodeAssert.equal(args[0], "app-server");
    NodeAssert.ok(args.includes('approval_policy="never"'));
    NodeAssert.ok(args.includes('sandbox_mode="read-only"'));
    NodeAssert.ok(args.includes('web_search="disabled"'));
    NodeAssert.ok(args.includes("features.shell_tool=false"));
    NodeAssert.ok(args.includes("features.unified_exec=false"));
    NodeAssert.ok(args.includes("features.hooks=false"));
    NodeAssert.ok(args.includes("features.codex_hooks=false"));
    NodeAssert.ok(args.includes("features.apps=false"));
    NodeAssert.ok(args.includes("features.plugins=false"));
    NodeAssert.ok(args.includes("features.connectors=false"));
    NodeAssert.equal(args.length, 3 + Object.keys(CODEX_UNATTENDED_APP_SERVER_CONFIG).length * 2);

    const managedArgs = codexUnattendedAppServerArgs(
      '-c \'model_provider="openai_token_sharing"\' -c "features.shell_tool=true"',
    );
    const providerIndex = managedArgs.indexOf('model_provider="openai_token_sharing"');
    const shellOffIndex = managedArgs.lastIndexOf("features.shell_tool=false");
    NodeAssert.ok(providerIndex > 0);
    NodeAssert.ok(shellOffIndex > managedArgs.indexOf("features.shell_tool=true"));
  });
});
