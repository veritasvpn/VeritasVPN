import { describe, expect, it } from "vitest";
import {
  counterDelta,
  dataUsageCopy,
  emptyUsageStore,
  formatUsageBytes,
  recordUsageSample,
  rolloverUsageStore,
} from "./dataUsage";

describe("dataUsage", () => {
  it("computes positive deltas and handles counter resets on reconnect", () => {
    expect(counterDelta(null, 500)).toBe(500);
    expect(counterDelta(500, 1200)).toBe(700);
    // Reconnect reset counter back down to 300: delta must be 300, never negative
    expect(counterDelta(1200, 300)).toBe(300);
    expect(counterDelta(300, 300)).toBe(0);
    expect(counterDelta(100, -5)).toBe(0);
  });

  it("accumulates today and month totals across samples and reconnects", () => {
    const t1 = new Date(2026, 11, 30, 10, 0, 0);
    let store = emptyUsageStore(t1);
    let step = recordUsageSample(store, null, { rx: 1000, tx: 400 }, t1);
    store = step.store;
    expect(store.today_rx).toBe(1000);
    expect(store.month_rx).toBe(1000);
    expect(store.today_tx).toBe(400);

    step = recordUsageSample(store, step.baseline, { rx: 2500, tx: 900 }, t1);
    store = step.store;
    expect(store.today_rx).toBe(2500);
    expect(store.today_tx).toBe(900);

    // Reconnect resets interface counters
    step = recordUsageSample(store, step.baseline, { rx: 600, tx: 200 }, t1);
    store = step.store;
    expect(store.today_rx).toBe(3100);
    expect(store.today_tx).toBe(1100);
    expect(store.month_rx).toBe(3100);
    expect(store.month_tx).toBe(1100);
  });

  it("rolls over today at local midnight and month on the 1st", () => {
    const dec30 = new Date(2026, 11, 30, 23, 59, 0);
    const store = {
      day_key: "2026-12-30",
      month_key: "2026-12",
      today_rx: 5000,
      today_tx: 1000,
      month_rx: 25000,
      month_tx: 5000,
    };
    const dec31 = new Date(2026, 11, 31, 0, 1, 0);
    const nextDay = rolloverUsageStore(store, dec31);
    expect(nextDay.day_key).toBe("2026-12-31");
    expect(nextDay.today_rx).toBe(0);
    expect(nextDay.today_tx).toBe(0);
    expect(nextDay.month_rx).toBe(25000);
    expect(nextDay.month_tx).toBe(5000);

    const jan1 = new Date(2027, 0, 1, 0, 1, 0);
    const nextMonth = rolloverUsageStore(nextDay, jan1);
    expect(nextMonth.day_key).toBe("2027-01-01");
    expect(nextMonth.month_key).toBe("2027-01");
    expect(nextMonth.today_rx).toBe(0);
    expect(nextMonth.month_rx).toBe(0);
    expect(nextMonth.month_tx).toBe(0);
    expect(dec30.getDate()).toBe(30);
  });

  it("formats bytes in EN and ES and keeps copy keys in parity", () => {
    expect(formatUsageBytes(512, "en")).toBe("512 B");
    expect(formatUsageBytes(1536, "en")).toBe("1.5 KB");
    expect(formatUsageBytes(1536, "es")).toBe("1,5 KB");
    expect(formatUsageBytes(4.2 * 1024 * 1024 * 1024, "en")).toBe("4.20 GB");
    expect(formatUsageBytes(4.2 * 1024 * 1024 * 1024, "es")).toBe("4,20 GB");

    const en = dataUsageCopy("en");
    const es = dataUsageCopy("es");
    expect(Object.keys(en).sort()).toEqual(Object.keys(es).sort());
  });
});
