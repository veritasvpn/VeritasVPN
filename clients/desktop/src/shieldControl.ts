// Veritas Shield master switch and 10-minute pause (desktop).
// Mirrors android/.../vpn/ShieldControl.kt so both apps behave the same.
import { readShieldFlags, writeShieldFlags, type ShieldFlags } from "./shield";

export type ShieldMode = "on" | "off" | "paused";

export type ShieldControlState = {
  /** What the peer filters with right now (all false while off or paused). */
  live: ShieldFlags;
  /** Mix to bring back when Shield is turned on or the pause ends. */
  saved: ShieldFlags | null;
  masterOff: boolean;
  /** Epoch ms when an active pause ends. 0 = not paused. */
  pausedUntilEpochMs: number;
  /** The live policy still has to reach the current peer. */
  syncPending: boolean;
};

export type ShieldTransition = {
  state: ShieldControlState;
  changed: boolean;
};

export const SHIELD_PAUSE_MS = 10 * 60 * 1000;

export const SHIELD_ALL_OFF: ShieldFlags = {
  block_malicious: false,
  block_ads: false,
  block_adult: false,
  block_trackers: false,
};

/** Sensible defaults when nothing was saved. */
export const SHIELD_DEFAULTS: ShieldFlags = {
  block_malicious: true,
  block_ads: false,
  block_adult: false,
  block_trackers: true,
};

export function anyOn(flags: ShieldFlags): boolean {
  return flags.block_malicious || flags.block_ads || flags.block_adult || flags.block_trackers;
}

export function sameFlags(a: ShieldFlags, b: ShieldFlags): boolean {
  return (
    a.block_malicious === b.block_malicious &&
    a.block_ads === b.block_ads &&
    a.block_adult === b.block_adult &&
    a.block_trackers === b.block_trackers
  );
}

export function isPaused(state: ShieldControlState, nowMs: number): boolean {
  return state.pausedUntilEpochMs > 0 && nowMs < state.pausedUntilEpochMs;
}

export function shieldMode(state: ShieldControlState, nowMs: number): ShieldMode {
  if (isPaused(state, nowMs)) return "paused";
  if (state.masterOff || !anyOn(state.live)) return "off";
  return "on";
}

export function remainingMs(state: ShieldControlState, nowMs: number): number {
  return isPaused(state, nowMs) ? state.pausedUntilEpochMs - nowMs : 0;
}

/** "9:42", rounded up so 10:00 shows at the start. */
export function formatRemaining(ms: number): string {
  const total = Math.ceil(Math.max(0, ms) / 1000);
  const sec = total % 60;
  return `${Math.floor(total / 60)}:${sec < 10 ? "0" : ""}${sec}`;
}

function restoreMix(saved: ShieldFlags | null): ShieldFlags {
  return saved && anyOn(saved) ? { ...saved } : { ...SHIELD_DEFAULTS };
}

function unchanged(state: ShieldControlState): ShieldTransition {
  return { state, changed: false };
}

/** Startup / timer / foreground check: restore the saved mix once the pause has ended. */
export function reconcileExpiry(state: ShieldControlState, nowMs: number): ShieldTransition {
  if (state.pausedUntilEpochMs <= 0 || nowMs < state.pausedUntilEpochMs) return unchanged(state);
  return {
    state: {
      ...state,
      live: restoreMix(state.saved),
      masterOff: false,
      pausedUntilEpochMs: 0,
      syncPending: true,
    },
    changed: true,
  };
}

export function setMaster(state: ShieldControlState, on: boolean, nowMs: number): ShieldTransition {
  const expired = reconcileExpiry(state, nowMs);
  const s = expired.state;
  if (on) {
    if (isPaused(s, nowMs)) return { ...resumeShield(s, nowMs), changed: true };
    if (shieldMode(s, nowMs) === "on") return expired;
    return {
      state: { ...s, live: restoreMix(s.saved), masterOff: false, pausedUntilEpochMs: 0 },
      changed: true,
    };
  }
  if (isPaused(s, nowMs)) {
    // Master off while paused: stay off, keep the paused mix for later.
    return {
      state: { ...s, live: { ...SHIELD_ALL_OFF }, masterOff: true, pausedUntilEpochMs: 0 },
      changed: true,
    };
  }
  if (shieldMode(s, nowMs) === "off") {
    if (s.masterOff) return expired;
    return { ...expired, state: { ...s, masterOff: true }, changed: true };
  }
  return {
    state: { ...s, live: { ...SHIELD_ALL_OFF }, saved: { ...s.live }, masterOff: true, pausedUntilEpochMs: 0 },
    changed: true,
  };
}

export function pauseShield(state: ShieldControlState, nowMs: number): ShieldTransition {
  const expired = reconcileExpiry(state, nowMs);
  const s = expired.state;
  if (shieldMode(s, nowMs) !== "on") return expired;
  return {
    state: {
      ...s,
      saved: { ...s.live },
      live: { ...SHIELD_ALL_OFF },
      masterOff: false,
      pausedUntilEpochMs: nowMs + SHIELD_PAUSE_MS,
    },
    changed: true,
  };
}

export function resumeShield(state: ShieldControlState, nowMs: number): ShieldTransition {
  const expired = reconcileExpiry(state, nowMs);
  const s = expired.state;
  if (!isPaused(s, nowMs)) return expired;
  return {
    state: { ...s, live: restoreMix(s.saved), masterOff: false, pausedUntilEpochMs: 0 },
    changed: true,
  };
}

/** One of the four category switches changed to `next`. */
export function setCategories(state: ShieldControlState, next: ShieldFlags, nowMs: number): ShieldTransition {
  const expired = reconcileExpiry(state, nowMs);
  const s = expired.state;
  if (shieldMode(s, nowMs) !== "on") {
    // While off or paused the switches show off. Turning one on re-enables Shield
    // with exactly the categories now switched on, and ends any pause.
    if (!anyOn(next)) return expired;
    return {
      state: { ...s, live: { ...next }, saved: { ...next }, masterOff: false, pausedUntilEpochMs: 0 },
      changed: true,
    };
  }
  if (!anyOn(next)) {
    // Turning off the last category is the same as turning Shield off.
    return { state: { ...s, live: { ...SHIELD_ALL_OFF }, saved: { ...s.live }, masterOff: true }, changed: true };
  }
  if (sameFlags(next, s.live)) return expired;
  return { state: { ...s, live: { ...next }, saved: { ...next } }, changed: true };
}

// ---- persistent storage (localStorage, same place as the four Shield flags) ----

const LS_SAVED = "veritas_shield_saved_mix";
const LS_MASTER_OFF = "veritas_shield_master_off";
const LS_PAUSED_UNTIL = "veritas_shield_paused_until_ms";
const LS_SYNC_PENDING = "veritas_shield_sync_pending";

function getItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function readSaved(): ShieldFlags | null {
  const raw = getItem(LS_SAVED);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ShieldFlags>;
    return {
      block_malicious: parsed.block_malicious === true,
      block_ads: parsed.block_ads === true,
      block_adult: parsed.block_adult === true,
      block_trackers: parsed.block_trackers === true,
    };
  } catch {
    return null;
  }
}

export function readShieldControl(): ShieldControlState {
  const until = Number(getItem(LS_PAUSED_UNTIL) ?? "0");
  return {
    live: readShieldFlags(),
    saved: readSaved(),
    masterOff: getItem(LS_MASTER_OFF) === "1",
    pausedUntilEpochMs: Number.isFinite(until) && until > 0 ? until : 0,
    syncPending: getItem(LS_SYNC_PENDING) === "1",
  };
}

export function writeShieldControl(state: ShieldControlState) {
  writeShieldFlags(state.live);
  try {
    if (state.saved) localStorage.setItem(LS_SAVED, JSON.stringify(state.saved));
    else localStorage.removeItem(LS_SAVED);
    localStorage.setItem(LS_MASTER_OFF, state.masterOff ? "1" : "0");
    localStorage.setItem(LS_PAUSED_UNTIL, String(state.pausedUntilEpochMs > 0 ? state.pausedUntilEpochMs : 0));
    localStorage.setItem(LS_SYNC_PENDING, state.syncPending ? "1" : "0");
  } catch {
    // ignore quota / private mode
  }
}

export function setShieldSyncPending(pending: boolean) {
  const state = readShieldControl();
  if (state.syncPending !== pending) writeShieldControl({ ...state, syncPending: pending });
}

/** Apply a transition to storage. Returns the stored state and whether it changed. */
export function applyShieldControl(
  action: (state: ShieldControlState, nowMs: number) => ShieldTransition,
  nowMs = Date.now(),
): ShieldTransition {
  const before = readShieldControl();
  const t = action(before, nowMs);
  if (JSON.stringify(t.state) !== JSON.stringify(before)) writeShieldControl(t.state);
  return t;
}

/** Restore an ended pause. Returns true when it restored. */
export function reconcileShieldExpiry(nowMs = Date.now()): boolean {
  return applyShieldControl(reconcileExpiry, nowMs).changed;
}

/** Flags to send on peer create: restores an ended pause first. */
export function shieldFlagsForConnect(nowMs = Date.now()): ShieldFlags {
  reconcileShieldExpiry(nowMs);
  return readShieldFlags();
}
