import { describe, expect, it } from "vitest";
import {
  clearTrustedList,
  decideWifiReminder,
  emptyTrustedWifiStore,
  ensureWifiSalt,
  hashSsid,
  removeTrustedHash,
  trustSsid,
  trustedWifiCopy,
} from "./trustedWifi";

describe("trustedWifi", () => {
  it("starts off by default and never returns a connect decision", async () => {
    const store = emptyTrustedWifiStore();
    expect(store.enabled).toBe(false);
    expect(store.trusted).toEqual([]);

    const decisions = await Promise.all([
      decideWifiReminder({ enabled: false, vpnConnected: false, ssid: "Home", trustedHashes: [], salt: "s", lastShownHash: null }),
      decideWifiReminder({ enabled: true, vpnConnected: true, ssid: "Home", trustedHashes: [], salt: "s", lastShownHash: null }),
      decideWifiReminder({ enabled: true, vpnConnected: false, ssid: null, trustedHashes: [], salt: "s", lastShownHash: null }),
      decideWifiReminder({ enabled: true, vpnConnected: false, ssid: "Cafe", trustedHashes: [], salt: "s", lastShownHash: null }),
    ]);
    expect(decisions.map((d) => d.decision)).toEqual([
      "SKIP_DISABLED",
      "SKIP_CONNECTED",
      "SKIP_NO_SSID",
      "SHOW",
    ]);
    for (const d of decisions) {
      // Hard rule: the decision itself must never be an action that connects.
      // Hard rule: only SHOW / SKIP_* decisions exist; none is a connect action.
      expect(["SHOW", "SKIP_TRUSTED", "SKIP_CONNECTED", "SKIP_DISABLED", "SKIP_ALREADY_SHOWN", "SKIP_NO_SSID"]).toContain(d.decision);
      expect(d.decision.startsWith("SKIP_") || d.decision === "SHOW").toBe(true);
    }
  });

  it("skips trusted networks and already-shown networks", async () => {
    const salt = "salt";
    const hash = await hashSsid(salt, "Home");
    const trusted = await decideWifiReminder({
      enabled: true,
      vpnConnected: false,
      ssid: "Home",
      trustedHashes: [hash],
      salt,
      lastShownHash: null,
    });
    expect(trusted.decision).toBe("SKIP_TRUSTED");

    const again = await decideWifiReminder({
      enabled: true,
      vpnConnected: false,
      ssid: "Cafe",
      trustedHashes: [],
      salt,
      lastShownHash: await hashSsid(salt, "Cafe"),
    });
    expect(again.decision).toBe("SKIP_ALREADY_SHOWN");
  });

  it("adds, removes, and clears trusted hashes without storing SSIDs", async () => {
    let store = ensureWifiSalt(emptyTrustedWifiStore());
    store = await trustSsid(store, "Home WiFi");
    expect(store.trusted).toHaveLength(1);
    expect(JSON.stringify(store)).not.toMatch(/Home WiFi/);

    store = await trustSsid(store, "Home WiFi");
    expect(store.trusted).toHaveLength(1);

    const hash = store.trusted[0];
    store = removeTrustedHash(store, hash);
    expect(store.trusted).toEqual([]);

    store = await trustSsid(store, "Cafe");
    store = clearTrustedList(store);
    expect(store.trusted).toEqual([]);
  });

  it("keeps EN and ES copy keys in parity", () => {
    const en = trustedWifiCopy("en");
    const es = trustedWifiCopy("es");
    expect(Object.keys(en).sort()).toEqual(Object.keys(es).sort());
  });
});
