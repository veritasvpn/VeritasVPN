import { describe, expect, it } from "vitest";
import {
  MAX_HISTORY_AGE_MS,
  MAX_HISTORY_ENTRIES,
  clearHistory,
  closeOpenSessionOnStartup,
  connectionHistoryCopy,
  emptyHistoryStore,
  endHistorySession,
  formatHistoryDuration,
  startHistorySession,
  touchOpenSession,
  trimHistoryEntries,
} from "./connectionHistory";

describe("connectionHistory", () => {
  it("starts off by default and records nothing while off", () => {
    const initial = emptyHistoryStore();
    expect(initial.enabled).toBe(false);
    expect(initial.entries).toEqual([]);
    const afterStart = startHistorySession(initial, "direct", 1_700_000_000_000);
    expect(afterStart.open_session).toBeNull();
    expect(afterStart.entries).toEqual([]);
  });

  it("records a session when enabled and merges roaming reconnects into the same session", () => {
    let store = emptyHistoryStore(true);
    const t0 = 1_700_000_000_000;
    store = startHistorySession(store, "stealth", t0);
    expect(store.open_session).toEqual({ start_ms: t0, last_seen_ms: t0, mode: "stealth" });

    // Roaming reconnect calls start again while open_session exists: must merge, not split
    store = startHistorySession(store, "stealth", t0 + 30_000);
    expect(store.open_session?.start_ms).toBe(t0);
    expect(store.open_session?.last_seen_ms).toBe(t0 + 30_000);
    expect(store.entries).toHaveLength(0);

    store = endHistorySession(store, "user", t0 + 125_000, 125_000);
    expect(store.open_session).toBeNull();
    expect(store.entries).toHaveLength(1);
    expect(store.entries[0]).toEqual({
      start_ms: t0,
      end_ms: t0 + 125_000,
      duration_ms: 125_000,
      mode: "stealth",
      end_reason: "user",
    });
  });

  it("clamps negative durations across backward wall-clock changes", () => {
    let store = emptyHistoryStore(true);
    const t0 = 1_700_000_100_000;
    store = startHistorySession(store, "direct", t0);
    // Wall clock jumped backwards by 5 minutes, monotonic duration is 90s
    store = endHistorySession(store, "user", t0 - 300_000, 90_000);
    expect(store.entries[0].duration_ms).toBe(90_000);
    expect(store.entries[0].end_ms).toBe(t0);

    // Without monotonic duration, backward jump clamps to 0
    store = startHistorySession(store, "direct", t0);
    store = endHistorySession(store, "lost", t0 - 60_000);
    expect(store.entries[0].duration_ms).toBe(0);
  });

  it("closes an open session left by a crash on next startup as connection lost", () => {
    let store = emptyHistoryStore(true);
    const t0 = 1_700_000_000_000;
    store = startHistorySession(store, "direct", t0);
    store = touchOpenSession(store, t0 + 180_000);

    const recovered = closeOpenSessionOnStartup(store, t0 + 600_000);
    expect(recovered.changed).toBe(true);
    expect(recovered.store.open_session).toBeNull();
    expect(recovered.store.entries).toHaveLength(1);
    expect(recovered.store.entries[0].end_reason).toBe("lost");
    expect(recovered.store.entries[0].duration_ms).toBe(180_000);
  });

  it("trims to last 200 entries and 90 days", () => {
    const now = 1_800_000_000_000;
    const entries = [
      {
        start_ms: now - MAX_HISTORY_AGE_MS - 1_000,
        end_ms: now - MAX_HISTORY_AGE_MS,
        duration_ms: 1_000,
        mode: "direct" as const,
        end_reason: "user" as const,
      },
      ...Array.from({ length: MAX_HISTORY_ENTRIES + 20 }, (_, i) => ({
        start_ms: now - i * 60_000,
        end_ms: now - i * 60_000 + 30_000,
        duration_ms: 30_000,
        mode: "direct" as const,
        end_reason: "user" as const,
      })),
    ];
    const trimmed = trimHistoryEntries(entries, now);
    expect(trimmed).toHaveLength(MAX_HISTORY_ENTRIES);
    expect(trimmed.every((e) => e.start_ms >= now - MAX_HISTORY_AGE_MS)).toBe(true);
    expect(trimmed[0].start_ms).toBeGreaterThan(trimmed[1].start_ms);
  });

  it("clears all entries while preserving enabled state", () => {
    let store = emptyHistoryStore(true);
    store = startHistorySession(store, "direct", 1_700_000_000_000);
    store = endHistorySession(store, "user", 1_700_000_060_000, 60_000);
    const cleared = clearHistory(store);
    expect(cleared.enabled).toBe(true);
    expect(cleared.entries).toEqual([]);
    expect(cleared.open_session).toBeNull();
  });

  it("formats durations and keeps EN/ES copy in parity", () => {
    expect(formatHistoryDuration(15_000, "en")).toBe("< 1m");
    expect(formatHistoryDuration(15_000, "es")).toBe("< 1 min");
    expect(formatHistoryDuration(5 * 60_000, "en")).toBe("5m");
    expect(formatHistoryDuration(5 * 60_000, "es")).toBe("5 min");
    expect(formatHistoryDuration(90 * 60_000, "en")).toBe("1h 30m");
    expect(formatHistoryDuration(90 * 60_000, "es")).toBe("1 h 30 min");

    const en = connectionHistoryCopy("en");
    const es = connectionHistoryCopy("es");
    expect(Object.keys(en).sort()).toEqual(Object.keys(es).sort());
    for (const val of [...Object.values(en), ...Object.values(es)]) {
      expect(val.trim().length).toBeGreaterThan(0);
    }
  });
});
