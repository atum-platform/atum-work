import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  forwardGrant,
  admitForwardSession,
  consentFingerprint,
  isAtumClient,
  lookupAtumClient,
  DesktopConnectorUnresponsiveError,
  isDesktopConnectorUnresponsiveError,
  NATIVE_CONSENT_TIMEOUT_MS,
  FORWARD_GRANT_CACHE_TTL_MS,
  FORWARD_GRANT_CACHE_MAX_ENTRIES,
  forwardGrantCacheSize,
  invalidateForwardGrantCache,
} from "./forwardAdmission.ts";

NodeTest.test(
  "forward OAuth and dispatch bind exact K2; revoke and renewal invalidate old tokens",
  async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-forward-"));
    const file = NodePath.join(dir, "consent.json");
    const g = {
      clientId: "oauth-client",
      binding: { owner: "o", agent: "a", generation: "1", mac: "mac", consent_revision: 1 },
      actor: "o",
      audience: "owner_dm",
      expiresAt: 9999999999999,
      enabled: true,
    };
    const save = async (rows) => {
      await NodeFSP.writeFile(file, JSON.stringify(rows), { mode: 0o600 });
    };
    try {
      await save([g]);
      const saved = JSON.stringify(g);
      NodeAssert.equal(await isAtumClient(file, "ordinary-client"), false);
      NodeAssert.equal(await isAtumClient(file, g.clientId), true);
      NodeAssert.deepEqual(await admitForwardSession(file, saved), g);
      await NodeAssert.rejects(admitForwardSession(file, "invalid"));
      await save([{ ...g, expiresAt: g.expiresAt + 1000 }]);
      NodeAssert.equal((await admitForwardSession(file, saved)).binding.consent_revision, 1);
      for (const change of [
        { actor: "foreign" },
        { audience: "group" },
        { enabled: false },
        { expiresAt: 0 },
      ]) {
        await save([{ ...g, ...change }]);
        await NodeAssert.rejects(forwardGrant(file, g.clientId));
        await NodeAssert.rejects(admitForwardSession(file, saved));
      }
      await save([{ ...g, binding: { ...g.binding, consent_revision: 2 } }]);
      await NodeAssert.rejects(admitForwardSession(file, saved));
      const renewed = JSON.stringify({ ...g, binding: { ...g.binding, consent_revision: 2 } });
      NodeAssert.equal((await admitForwardSession(file, renewed)).binding.consent_revision, 2);
      await save([{ ...g, binding: { ...g.binding, mac: "other-mac" } }]);
      await NodeAssert.rejects(forwardGrant(file, g.clientId));
      await save([g, g]);
      await NodeAssert.rejects(forwardGrant(file, g.clientId));
      await save([g]);
      await save([{ ...g, enabled: "false" }]);
      await NodeAssert.rejects(forwardGrant(file, g.clientId));
      await save([g]);
      await forwardGrant(file, g.clientId);
      await NodeFSP.rename(file, file + ".backup");
      await NodeFSP.symlink(file + ".backup", file);
      await NodeAssert.rejects(forwardGrant(file, g.clientId));
      NodeAssert.equal(forwardGrantCacheSize(), 0);
      await NodeFSP.unlink(file);
      await NodeFSP.rename(file + ".backup", file);
      await NodeFSP.chmod(file, 0o644);
      await NodeAssert.rejects(forwardGrant(file, g.clientId));
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "forwardGrant validates optional allowedAgents allowlist without changing consentFingerprint",
  async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-forward-allowed-"));
    const file = NodePath.join(dir, "consent.json");
    const uuidA = "11111111-1111-4111-8111-11111111111a";
    const uuidB = "22222222-2222-4222-8222-22222222222b";
    const fixedNow = 1_700_000_000_000;
    const base = {
      clientId: "connect-schedule-client",
      binding: {
        owner: "o",
        agent: "atum-connect",
        generation: "1",
        mac: "mac",
        consent_revision: 1,
      },
      actor: "o",
      audience: "owner_schedule",
      expiresAt: 9999999999999,
      enabled: true,
    };
    const save = async (rows) => {
      await NodeFSP.writeFile(file, JSON.stringify(rows), { mode: 0o600 });
    };
    try {
      const saved = JSON.stringify(base);
      const baseFingerprint = consentFingerprint(base);
      NodeAssert.equal(consentFingerprint({ ...base, allowedAgents: [] }), baseFingerprint);
      NodeAssert.equal(
        consentFingerprint({ ...base, allowedAgents: [uuidA, uuidB] }),
        baseFingerprint,
      );

      // Valid allowlists (empty, populated, and exact max of 256 canonical lowercase UUIDs)
      const maxValid = Array.from(
        { length: 256 },
        (_, i) => `00000000-0000-4000-8000-${i.toString(16).padStart(12, "0")}`,
      );
      for (const allowedAgents of [[], [uuidA], [uuidA, uuidB], maxValid]) {
        await save([{ ...base, allowedAgents }]);
        const loaded = await forwardGrant(file, base.clientId, fixedNow, true);
        NodeAssert.deepEqual(loaded.allowedAgents, allowedAgents);
        const admitted = await admitForwardSession(file, saved, true);
        NodeAssert.deepEqual(admitted.allowedAgents, allowedAgents);
      }

      // Malformed, uppercase, non-array, non-string, and >256 entries fail closed
      const overMax = [...maxValid, "00000000-0000-4000-8000-000000000100"];
      for (const badAllowedAgents of [
        null,
        uuidA,
        {},
        42,
        [""],
        ["nova"],
        [uuidA.toUpperCase()],
        ["11111111-1111-4111-8111-11111111111A"],
        [` ${uuidA}`],
        [`${uuidA} `],
        ["11111111-1111-4111-8111-11111111111g"],
        [123],
        [null],
        [uuidA, "not-a-uuid"],
        overMax,
      ]) {
        await save([{ ...base, allowedAgents: badAllowedAgents }]);
        await NodeAssert.rejects(
          forwardGrant(file, base.clientId, fixedNow, true),
          /Owner consent required/,
        );
        await NodeAssert.rejects(admitForwardSession(file, saved, true), /Owner consent required/);
      }
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "forwardGrant cache uses bounded LRU capacity, longer TTL, and immediate file-stat revocation",
  async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-forward-cache-"));
    const base = {
      clientId: "cached-client",
      binding: { owner: "o", agent: "a", generation: "1", mac: "mac", consent_revision: 1 },
      actor: "o",
      audience: "owner_dm",
      expiresAt: 9999999999999,
      enabled: true,
    };
    try {
      invalidateForwardGrantCache();
      NodeAssert.equal(FORWARD_GRANT_CACHE_TTL_MS >= 15_000, true);
      NodeAssert.equal(FORWARD_GRANT_CACHE_TTL_MS <= 30_000, true);

      // Fill beyond FORWARD_GRANT_CACHE_MAX_ENTRIES distinct paths -> map remains strictly bounded.
      const totalFiles = FORWARD_GRANT_CACHE_MAX_ENTRIES + 12;
      const fixedNow = 1_700_000_000_000;
      for (let i = 0; i < totalFiles; i += 1) {
        const p = NodePath.join(dir, `grants-${i}.json`);
        await NodeFSP.writeFile(p, JSON.stringify([{ ...base, clientId: `client-${i}` }]), {
          mode: 0o600,
        });
        const grant = await forwardGrant(p, `client-${i}`, fixedNow);
        NodeAssert.equal(grant.clientId, `client-${i}`);
        NodeAssert.equal(forwardGrantCacheSize() <= FORWARD_GRANT_CACHE_MAX_ENTRIES, true);
      }
      NodeAssert.equal(forwardGrantCacheSize(), FORWARD_GRANT_CACHE_MAX_ENTRIES);

      // Immediate revocation via file write still invalidates within the TTL window.
      const target = NodePath.join(dir, `grants-${totalFiles - 1}.json`);
      const withinTtl = fixedNow + 5_000;
      NodeAssert.equal(
        (await forwardGrant(target, `client-${totalFiles - 1}`, withinTtl)).enabled,
        true,
      );
      await NodeFSP.writeFile(
        target,
        JSON.stringify([{ ...base, clientId: `client-${totalFiles - 1}`, enabled: false }]),
        { mode: 0o600 },
      );
      await NodeAssert.rejects(
        forwardGrant(target, `client-${totalFiles - 1}`, withinTtl),
        /Owner consent required/,
      );
    } finally {
      invalidateForwardGrantCache();
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "native-consent loopback timeout, 5xx, network errors classify as DesktopConnectorUnresponsiveError while 200 revoked/empty and 4xx stay fail-closed",
  { timeout: 5_000 },
  async () => {
    NodeAssert.equal(NATIVE_CONSENT_TIMEOUT_MS, 2_500);

    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-forward-native-"));
    const file = NodePath.join(dir, "consent.json");
    const grant = {
      clientId: "native-client",
      binding: { owner: "o", agent: "a", generation: "1", mac: "mac", consent_revision: 1 },
      actor: "o",
      audience: "owner_dm",
      expiresAt: 9999999999999,
      enabled: true,
    };
    await NodeFSP.writeFile(file, JSON.stringify([grant]), { mode: 0o600 });

    const openSockets = new Set();
    let mode = "valid";
    const server = NodeHttp.createServer((request, response) => {
      NodeAssert.equal(request.url, "/native-consent");
      NodeAssert.equal(request.headers.authorization, "Bearer connector-secret");
      if (mode === "hang") {
        // Intentionally never respond so AbortSignal.timeout triggers.
        return;
      }
      if (mode === "503") {
        response.writeHead(503, { "content-type": "application/json" });
        response.end('{"error":"unavailable"}');
        return;
      }
      if (mode === "500") {
        response.writeHead(500, { "content-type": "text/plain" });
        response.end("internal error");
        return;
      }
      if (mode === "401") {
        response.writeHead(401, { "content-type": "application/json" });
        response.end('{"error":"unauthorized"}');
        return;
      }
      if (mode === "revoked") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ grants: [{ ...grant, enabled: false }] }));
        return;
      }
      if (mode === "empty") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ grants: [] }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ grants: [grant] }));
    });
    server.on("connection", (socket) => {
      openSockets.add(socket);
      socket.on("close", () => openSockets.delete(socket));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const options = {
      endpoint: `http://127.0.0.1:${port}/ask`,
      token: "connector-secret",
      timeoutMs: 80,
    };

    try {
      // Valid 200 live grant succeeds.
      mode = "valid";
      const admitted = await forwardGrant(file, grant.clientId, undefined, false, options);
      NodeAssert.deepEqual(admitted, grant);

      // Hanging /native-consent rejects fast with DesktopConnectorUnresponsiveError.
      mode = "hang";
      await NodeAssert.rejects(
        forwardGrant(file, grant.clientId, undefined, false, options),
        (err) => {
          NodeAssert.equal(err instanceof DesktopConnectorUnresponsiveError, true);
          NodeAssert.equal(isDesktopConnectorUnresponsiveError(err), true);
          NodeAssert.equal(err.code, "desktop_connector_unresponsive");
          NodeAssert.equal(err.causeReason, "timeout");
          NodeAssert.equal(typeof err.elapsedMs, "number");
          NodeAssert.equal(err.elapsedMs >= 50 && err.elapsedMs < 2_000, true);
          return true;
        },
      );

      // isAtumClient also uses bounded timeout and preserves its boolean contract on hang.
      const unknownFile = NodePath.join(dir, "empty-snapshot.json");
      await NodeFSP.writeFile(unknownFile, JSON.stringify([]), { mode: 0o600 });
      NodeAssert.equal(await isAtumClient(unknownFile, grant.clientId, options), false);
      await NodeAssert.rejects(
        lookupAtumClient(unknownFile, grant.clientId, options),
        isDesktopConnectorUnresponsiveError,
      );
      for (const endpoint of [
        "invalid",
        "https://127.0.0.1/ask",
        "http://localhost/ask",
        "http://127.0.0.1/ask?query",
      ]) {
        const invalid = { ...options, endpoint };
        NodeAssert.equal(await isAtumClient(unknownFile, grant.clientId, invalid), false);
        await NodeAssert.rejects(
          forwardGrant(file, grant.clientId, undefined, false, invalid),
          (err) => !isDesktopConnectorUnresponsiveError(err),
        );
      }

      // 503 and 500 from /native-consent classify as DesktopConnectorUnresponsiveError.
      for (const [statusMode, expectedReason] of [
        ["503", "http_503"],
        ["500", "http_500"],
      ]) {
        mode = statusMode;
        await NodeAssert.rejects(
          admitForwardSession(file, JSON.stringify(grant), false, options),
          (err) => {
            NodeAssert.equal(isDesktopConnectorUnresponsiveError(err), true);
            NodeAssert.equal(err.code, "desktop_connector_unresponsive");
            NodeAssert.equal(err.causeReason, expectedReason);
            return true;
          },
        );
      }

      // 401 from /native-consent stays normal fail-closed "Consent unavailable".
      mode = "401";
      await NodeAssert.rejects(
        forwardGrant(file, grant.clientId, undefined, false, options),
        (err) => {
          NodeAssert.equal(isDesktopConnectorUnresponsiveError(err), false);
          NodeAssert.match(err.message, /Consent unavailable/);
          return true;
        },
      );

      // 200 with revoked or empty grants stays normal "Owner consent required".
      for (const consentMode of ["revoked", "empty"]) {
        mode = consentMode;
        await NodeAssert.rejects(
          forwardGrant(file, grant.clientId, undefined, false, options),
          (err) => {
            NodeAssert.equal(isDesktopConnectorUnresponsiveError(err), false);
            NodeAssert.match(err.message, /Owner consent required/);
            return true;
          },
        );
      }

      // Destroy hanging connections, close server, and verify connection-refused classifies as unresponsive.
      for (const socket of openSockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
      await NodeAssert.rejects(
        forwardGrant(file, grant.clientId, undefined, false, options),
        (err) => {
          NodeAssert.equal(isDesktopConnectorUnresponsiveError(err), true);
          NodeAssert.equal(err.code, "desktop_connector_unresponsive");
          return true;
        },
      );
    } finally {
      for (const socket of openSockets) socket.destroy();
      if (server.listening) {
        await new Promise((resolve) => server.close(resolve));
      }
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "remote /native-consent does not misclassify missing local snapshot ENOENT as permanent 403 while preserving fail-closed security checks",
  { timeout: 5_000 },
  async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-forward-enoent-"));
    const missingFile = NodePath.join(dir, "does-not-exist.json");
    const grant = {
      clientId: "native-client",
      binding: { owner: "o", agent: "a", generation: "1", mac: "mac", consent_revision: 1 },
      actor: "o",
      audience: "owner_dm",
      expiresAt: 9999999999999,
      enabled: true,
    };
    const openSockets = new Set();
    let mode = "valid";
    const server = NodeHttp.createServer((_request, response) => {
      if (mode === "hang") return;
      if (mode === "503") {
        response.writeHead(503, { "content-type": "application/json" });
        response.end('{"error":"unavailable"}');
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ grants: [grant] }));
    });
    server.on("connection", (socket) => {
      openSockets.add(socket);
      socket.on("close", () => openSockets.delete(socket));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const options = {
      endpoint: `http://127.0.0.1:${port}/ask`,
      token: "connector-secret",
      timeoutMs: 80,
    };

    try {
      // 1. Healthy remote succeeds even when the local snapshot path does not exist (ENOENT).
      mode = "valid";
      const admitted = await forwardGrant(missingFile, grant.clientId, undefined, false, options);
      NodeAssert.deepEqual(admitted, grant);
      NodeAssert.equal(await lookupAtumClient(missingFile, grant.clientId, options), true);
      NodeAssert.equal(await lookupAtumClient(missingFile, "other-client", options), false);

      // 2. Hanging / 503 remote with ENOENT snapshot surfaces DesktopConnectorUnresponsiveError (503, not 403).
      for (const failureMode of ["hang", "503"]) {
        mode = failureMode;
        await NodeAssert.rejects(
          forwardGrant(missingFile, grant.clientId, undefined, false, options),
          isDesktopConnectorUnresponsiveError,
        );
        await NodeAssert.rejects(
          lookupAtumClient(missingFile, grant.clientId, options),
          isDesktopConnectorUnresponsiveError,
        );
      }

      // 3. Without remote connector, ENOENT still fails closed.
      await NodeAssert.rejects(forwardGrant(missingFile, grant.clientId));
      await NodeAssert.rejects(lookupAtumClient(missingFile, grant.clientId));

      // 4. Security violations on an existing local snapshot (world-readable / symlink) still fail closed in lookupAtumClient.
      mode = "valid";
      const badPermFile = NodePath.join(dir, "world-readable.json");
      await NodeFSP.writeFile(badPermFile, JSON.stringify([]), { mode: 0o644 });
      await NodeAssert.rejects(
        lookupAtumClient(badPermFile, grant.clientId, options),
        /Invalid consent snapshot/,
      );
      const linkTarget = NodePath.join(dir, "target.json");
      const linkFile = NodePath.join(dir, "symlink.json");
      await NodeFSP.writeFile(linkTarget, JSON.stringify([]), { mode: 0o600 });
      await NodeFSP.symlink(linkTarget, linkFile);
      await NodeAssert.rejects(
        lookupAtumClient(linkFile, grant.clientId, options),
        /Invalid consent snapshot/,
      );
    } finally {
      for (const socket of openSockets) socket.destroy();
      if (server.listening) {
        await new Promise((resolve) => server.close(resolve));
      }
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  },
);
