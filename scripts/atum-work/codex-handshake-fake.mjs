// Inert signed-out app-server for the archive probe. Never start a real provider.
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

const [receipt, command, ...args] = process.argv.slice(2);
if (command === "--version" || command === "-V") {
  console.log("codex-cli 0.174.0");
} else if (command !== "app-server") {
  process.exitCode = 1;
} else if (args.includes("--help")) {
  console.log("codex app-server");
} else {
  const methods = [];
  let clientInfo;
  const lines = NodeReadline.createInterface({ input: process.stdin });
  for await (const line of lines) {
    const { id, method, params } = JSON.parse(line);
    if (!method) continue;
    methods.push(method);
    if (method === "initialize") {
      const { name, title, version } = params.clientInfo;
      clientInfo = { name, title, version };
      const result = {
        userAgent: "mock-codex/0.174.0",
        codexHome: process.env.CODEX_HOME,
        platformFamily: "unix",
        platformOs: "macos",
      };
      console.log(JSON.stringify({ id, result }));
    } else if (method === "account/read") {
      const originator = process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE;
      const result = { account: null, requiresOpenaiAuth: true };
      // Work can stop the signed-out peer as soon as it receives this reply.
      const pending = `${receipt}.${process.pid}`;
      NodeFS.writeFileSync(pending, JSON.stringify({ methods, clientInfo, originator }), {
        mode: 0o600,
      });
      NodeFS.renameSync(pending, receipt);
      console.log(JSON.stringify({ id, result }));
    } else if (id !== undefined) {
      console.log(JSON.stringify({ id, error: { code: -32601, message: "Unsupported method" } }));
    }
  }
}
