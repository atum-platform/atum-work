import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  forwardGrant,
  admitForwardSession,
  consentFingerprint,
  isAtumClient,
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
