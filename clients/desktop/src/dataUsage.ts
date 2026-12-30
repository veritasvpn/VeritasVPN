// On-device VPN data usage meter (Linux).
// Pure accounting logic: tracks today and this month (local calendar)
// through the VPN interface, handles counter resets/decreases on reconnect,
// formats bytes in EN/ES, and supports reset without double-counting.

import type { BillingLang } from "./billingCopy";

export type DataUsageStore = {
  day_key: string;
  month_key: string;
  today_rx: number;
  today_tx: number;
  month_rx: number;
  month_tx: number;
};

export type SampleBaseline = {
  rx: number;
  tx: number;
};

export function localDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function localMonthKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export function emptyUsageStore(now: Date = new Date()): DataUsageStore {
  return {
    day_key: localDayKey(now),
    month_key: localMonthKey(now),
    today_rx: 0,
    today_tx: 0,
    month_rx: 0,
    month_tx: 0,
  };
}

export function rolloverUsageStore(store: DataUsageStore, now: Date): DataUsageStore {
  const dayKey = localDayKey(now);
  const monthKey = localMonthKey(now);
  const sameMonth = store.month_key === monthKey;
  const sameDay = store.day_key === dayKey;
  return {
    day_key: dayKey,
    month_key: monthKey,
    today_rx: sameDay ? Math.max(0, store.today_rx) : 0,
    today_tx: sameDay ? Math.max(0, store.today_tx) : 0,
    month_rx: sameMonth ? Math.max(0, store.month_rx) : 0,
    month_tx: sameMonth ? Math.max(0, store.month_tx) : 0,
  };
}

/**
 * Compute non-negative counter delta, safely handling WireGuard interface
 * counter resets on reconnect (when current < previous, delta = current).
 */
export function counterDelta(prev: number | null, current: number): number {
  const safeCur = Number.isFinite(current) && current > 0 ? Math.floor(current) : 0;
  if (prev === null || !Number.isFinite(prev) || prev < 0) {
    return safeCur;
  }
  const safePrev = Math.floor(prev);
  if (safeCur >= safePrev) {
    return safeCur - safePrev;
  }
  return safeCur;
}

export function recordUsageSample(
  store: DataUsageStore,
  prev: SampleBaseline | null,
  current: SampleBaseline,
  now: Date,
): { store: DataUsageStore; baseline: SampleBaseline; changed: boolean } {
  const rolled = rolloverUsageStore(store, now);
  const curRx = Number.isFinite(current.rx) && current.rx > 0 ? Math.floor(current.rx) : 0;
  const curTx = Number.isFinite(current.tx) && current.tx > 0 ? Math.floor(current.tx) : 0;
  const dRx = counterDelta(prev ? prev.rx : null, curRx);
  const dTx = counterDelta(prev ? prev.tx : null, curTx);
  const next: DataUsageStore = {
    ...rolled,
    today_rx: rolled.today_rx + dRx,
    today_tx: rolled.today_tx + dTx,
    month_rx: rolled.month_rx + dRx,
    month_tx: rolled.month_tx + dTx,
  };
  const changed =
    dRx > 0 ||
    dTx > 0 ||
    rolled.day_key !== store.day_key ||
    rolled.month_key !== store.month_key;
  return {
    store: next,
    baseline: { rx: curRx, tx: curTx },
    changed,
  };
}

export function formatUsageBytes(bytes: number, lang: BillingLang): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  const formatNum = (val: number, decimals: number) => {
    const fixed = val.toFixed(decimals);
    return lang === "es" ? fixed.replace(".", ",") : fixed;
  };
  if (safe < 1024) return `${Math.floor(safe)} B`;
  if (safe < 1024 * 1024) return `${formatNum(safe / 1024, 1)} KB`;
  if (safe < 1024 * 1024 * 1024) return `${formatNum(safe / (1024 * 1024), 1)} MB`;
  return `${formatNum(safe / (1024 * 1024 * 1024), 2)} GB`;
}

export type DataUsageCopy = {
  cardLabel: string;
  thisMonthTitle: string;
  todayLabel: string;
  download: string;
  upload: string;
  note: string;
  resetBtn: string;
  resetConfirmTitle: string;
  resetConfirmBody: string;
  resetConfirmAction: string;
  cancel: string;
  saveError: string;
};

const EN_COPY: DataUsageCopy = {
  cardLabel: "VPN DATA USAGE",
  thisMonthTitle: "This month through VeritasVPN",
  todayLabel: "Today",
  download: "Down",
  upload: "Up",
  note: "Counted on this device only. Traffic outside the VPN is not counted.",
  resetBtn: "Reset counter",
  resetConfirmTitle: "Reset data usage counter?",
  resetConfirmBody: "This clears today's and this month's VPN data totals on this device.",
  resetConfirmAction: "Reset counter",
  cancel: "Cancel",
  saveError: "Couldn't update data usage on this device. Try again.",
};

const ES_COPY: DataUsageCopy = {
  cardLabel: "USO DE DATOS VPN",
  thisMonthTitle: "Este mes a través de VeritasVPN",
  todayLabel: "Hoy",
  download: "Bajada",
  upload: "Subida",
  note: "Contado solo en este dispositivo. El tráfico fuera de la VPN no se cuenta.",
  resetBtn: "Reiniciar contador",
  resetConfirmTitle: "¿Reiniciar el contador de datos?",
  resetConfirmBody: "Esto borra los totales de datos VPN de hoy y de este mes en este dispositivo.",
  resetConfirmAction: "Reiniciar contador",
  cancel: "Cancelar",
  saveError: "No se pudo actualizar el uso de datos en este dispositivo. Inténtalo de nuevo.",
};

export function dataUsageCopy(lang: BillingLang): DataUsageCopy {
  return lang === "es" ? ES_COPY : EN_COPY;
}
