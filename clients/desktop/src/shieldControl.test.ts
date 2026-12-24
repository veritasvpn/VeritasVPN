import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SHIELD_ALL_OFF,
  SHIELD_PAUSE_MS,
  applyShieldControl,
  formatRemaining,
  pauseShield,
  readShieldControl,
  reconcileShieldExpiry,
  resumeShield,
  setCategories,
  setMaster,
  setShieldSyncPending,
  shieldFlagsForConnect,
  shieldMode,
  writeShieldControl,
  type ShieldControlState,
} from "./shieldControl";
import type { ShieldFlags } from "./shield";
import { SHIELD_CONTROL_COPY } from "./shieldControlCopy";

const t0 = 1_800_000_000_000;
const custom: ShieldFlags = { block_malicious: true, block_ads: true, block_adult: true, block_trackers: false };

function fresh(live: ShieldFlags = { block_malicious: true, block_ads: false, block_adult: false, block_trackers: true }): ShieldControlState {
  return { live, saved: null, masterOff: false, pausedUntilEpochMs: 0, syncPending: false };
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => { map.set(k, String(v)); },
    removeItem: (k: string) => { map.delete(k); },
  };
}

describe("shield master switch and pause logic", () => {
  it("master off saves the mix and master on restores it", () => {
    const off = setMaster(fresh(custom), false, t0);
    expect(off.state.live).toEqual(SHIELD_ALL_OFF);
    expect(off.state.saved).toEqual(custom);
    expect(shieldMode(off.state, t0)).toBe("off");
    const on = setMaster(off.state, true, t0 + 5000);
    expect(on.state.live).toEqual(custom);
    expect(shieldMode(on.state, t0 + 5000)).toBe("on");
  });

  it("master on without a saved mix uses defaults", () => {
    const off = { ...fresh(SHIELD_ALL_OFF), masterOff: true };
    expect(setMaster(off, true, t0).state.live).toEqual({
      block_malicious: true, block_ads: false, block_adult: false, block_trackers: true,
    });
  });

  it("pause saves the mix, turns filtering off and sets a 10 minute deadline", () => {
    const paused = pauseShield(fresh(custom), t0);
    expect(paused.state.saved).toEqual(custom);
    expect(paused.state.live).toEqual(SHIELD_ALL_OFF);
    expect(paused.state.pausedUntilEpochMs).toBe(t0 + SHIELD_PAUSE_MS);
    expect(shieldMode(paused.state, t0)).toBe("paused");
  });

  it("pause does nothing when Shield is off", () => {
    const off = setMaster(fresh(custom), false, t0).state;
    expect(pauseShield(off, t0).changed).toBe(false);
  });

  it("restores the saved mix when the pause ends, including after a restart", () => {
    const stored = { ...pauseShield(fresh(custom), t0).state };
    expect(reconcileExpiryUnchanged(stored, t0 + 9 * 60_000)).toBe(true);
    const later = t0 + 11 * 60_000;
    const restored = reconcileShieldExpiryAt(stored, later);
    expect(restored.changed).toBe(true);
    expect(restored.state.live).toEqual(custom);
    expect(restored.state.pausedUntilEpochMs).toBe(0);
    expect(restored.state.syncPending).toBe(true);
    expect(shieldMode(restored.state, later)).toBe("on");
  });

  it("manual resume restores the saved mix", () => {
    const paused = pauseShield(fresh(custom), t0).state;
    const resumed = resumeShield(paused, t0 + 60_000);
    expect(resumed.state.live).toEqual(custom);
    expect(resumed.state.pausedUntilEpochMs).toBe(0);
  });

  it("master on while paused resumes, master off while paused stays off and keeps the mix", () => {
    const paused = pauseShield(fresh(custom), t0).state;
    expect(setMaster(paused, true, t0 + 1000).state.live).toEqual(custom);
    const off = setMaster(paused, false, t0 + 1000).state;
    expect(shieldMode(off, t0 + 20 * 60_000)).toBe("off");
    expect(setMaster(off, true, t0 + 2000).state.live).toEqual(custom);
  });

  it("turning a category on while off or paused re-enables Shield and cancels the pause", () => {
    const off = setMaster(fresh(custom), false, t0).state;
    const adsOnly = { ...SHIELD_ALL_OFF, block_ads: true };
    const fromOff = setCategories(off, adsOnly, t0 + 1000);
    expect(fromOff.state.live).toEqual(adsOnly);
    expect(shieldMode(fromOff.state, t0 + 1000)).toBe("on");

    const paused = pauseShield(fresh(custom), t0).state;
    const fromPaused = setCategories(paused, adsOnly, t0 + 1000);
    expect(fromPaused.state.live).toEqual(adsOnly);
    expect(fromPaused.state.pausedUntilEpochMs).toBe(0);
    expect(reconcileShieldExpiryAt(fromPaused.state, t0 + 30 * 60_000).changed).toBe(false);
  });

  it("turning off the last category turns Shield off and keeps the mix", () => {
    const onlyAds = { ...SHIELD_ALL_OFF, block_ads: true };
    const t = setCategories(fresh(onlyAds), SHIELD_ALL_OFF, t0);
    expect(shieldMode(t.state, t0)).toBe("off");
    expect(setMaster(t.state, true, t0 + 1).state.live).toEqual(onlyAds);
  });

  it("formats the countdown", () => {
    expect(formatRemaining(600_000)).toBe("10:00");
    expect(formatRemaining(581_100)).toBe("9:42");
    expect(formatRemaining(1)).toBe("0:01");
    expect(formatRemaining(0)).toBe("0:00");
  });
});

function reconcileShieldExpiryAt(state: ShieldControlState, now: number) {
  return applyForTest(state, now);
}
function applyForTest(state: ShieldControlState, now: number) {
  // reconcile through the exported transition
  return reconcileExpiryDirect(state, now);
}
import { reconcileExpiry as reconcileExpiryDirect } from "./shieldControl";
function reconcileExpiryUnchanged(state: ShieldControlState, now: number) {
  return !reconcileExpiryDirect(state, now).changed;
}

describe("shield control persistence", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
  });

  it("keeps the pause across an app restart and restores on startup after expiry", () => {
    writeShieldControl(fresh(custom));
    applyShieldControl(pauseShield, t0);
    // "Restart": read again from storage.
    const afterRestart = readShieldControl();
    expect(afterRestart.pausedUntilEpochMs).toBe(t0 + SHIELD_PAUSE_MS);
    expect(afterRestart.saved).toEqual(custom);
    expect(afterRestart.live).toEqual(SHIELD_ALL_OFF);
    expect(reconcileShieldExpiry(t0 + 5 * 60_000)).toBe(false);
    expect(shieldFlagsForConnect(t0 + 11 * 60_000)).toEqual(custom);
    expect(readShieldControl().syncPending).toBe(true);
  });

  it("remembers the master-off mix across restarts", () => {
    writeShieldControl(fresh(custom));
    applyShieldControl((s, n) => setMaster(s, false, n), t0);
    expect(shieldMode(readShieldControl(), t0)).toBe("off");
    applyShieldControl((s, n) => setMaster(s, true, n), t0 + 1);
    expect(readShieldControl().live).toEqual(custom);
  });

  it("tracks pending sync", () => {
    writeShieldControl(fresh(custom));
    setShieldSyncPending(true);
    expect(readShieldControl().syncPending).toBe(true);
    setShieldSyncPending(false);
    expect(readShieldControl().syncPending).toBe(false);
  });

  it("defaults to Shield on with the standard mix when nothing is stored", () => {
    const state = readShieldControl();
    expect(shieldMode(state, t0)).toBe("on");
    expect(state.saved).toBeNull();
  });
});

describe("shield control copy", () => {
  it("has every string in English and Spanish, with the malware and phishing notice", () => {
    for (const lang of ["en", "es"] as const) {
      const c = SHIELD_CONTROL_COPY[lang];
      for (const value of [c.masterTitle, c.masterSubtitle, c.advanced, c.pause, c.resumeNow, c.offNotice, c.pausedNotice, c.updateFailed, c.syncPending, c.state.on, c.state.off, c.state.paused]) {
        expect(value.trim().length).toBeGreaterThan(0);
      }
      expect(c.pausedCountdown("9:42")).toContain("9:42");
    }
    expect(SHIELD_CONTROL_COPY.en.offNotice).toMatch(/Malware and phishing protection is also off/);
    expect(SHIELD_CONTROL_COPY.en.pausedNotice).toMatch(/Malware and phishing protection is also paused/);
    expect(SHIELD_CONTROL_COPY.es.offNotice).toMatch(/malware y phishing también está desactivada/);
    expect(SHIELD_CONTROL_COPY.es.pausedNotice).toMatch(/malware y phishing también está en pausa/);
    expect(SHIELD_CONTROL_COPY.en.pausedCountdown("9:42")).toBe("Paused — resumes in 9:42");
    expect(SHIELD_CONTROL_COPY.es.pausedCountdown("9:42")).toBe("En pausa — se reanuda en 9:42");
  });
});
