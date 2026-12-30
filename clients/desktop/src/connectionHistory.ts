// On-device connection history (Linux).
// Pure logic: off by default, bounded to 200 entries or 90 days,
// clamps negative durations on clock skew, merges roaming reconnects
// within an open session, and closes crashed sessions on next startup.
// Never stores IPs, network names (SSIDs), or server endpoints.

import type { BillingLang } from "./billingCopy";

export const MAX_HISTORY_ENTRIES = 200;
export const MAX_HISTORY_AGE_MS = 90 * 24 * 60 * 60 * 1000;

export type HistoryMode = "direct" | "stealth";
export type HistoryEndReason = "user" | "lost";

export type HistoryEntry = {
  start_ms: number;
  end_ms: number;
  duration_ms: number;
  mode: HistoryMode;
  end_reason: HistoryEndReason;
};

export type OpenSession = {
  start_ms: number;
  last_seen_ms: number;
  mode: HistoryMode;
};

export type ConnectionHistoryStore = {
  enabled: boolean;
  open_session: OpenSession | null;
  entries: HistoryEntry[];
};

export function emptyHistoryStore(enabled = false): ConnectionHistoryStore {
  return { enabled, open_session: null, entries: [] };
}

export function normalizeMode(transport: string): HistoryMode {
  return transport.toLowerCase() === "stealth" ? "stealth" : "direct";
}

export function trimHistoryEntries(entries: HistoryEntry[], nowMs: number): HistoryEntry[] {
  const cutoff = nowMs > MAX_HISTORY_AGE_MS ? nowMs - MAX_HISTORY_AGE_MS : 0;
  return [...entries]
    .filter((entry) => entry.start_ms >= cutoff)
    .sort((a, b) => b.start_ms - a.start_ms)
    .slice(0, MAX_HISTORY_ENTRIES);
}

/**
 * Start a new session when connected. If a session is already open (for example
 * after a roaming reconnect), keep the existing open session and update last_seen_ms
 * rather than flooding the log with short sessions.
 */
export function startHistorySession(
  store: ConnectionHistoryStore,
  mode: HistoryMode,
  nowMs: number,
): ConnectionHistoryStore {
  if (!store.enabled) return store;
  if (store.open_session) {
    return {
      ...store,
      open_session: {
        ...store.open_session,
        last_seen_ms: Math.max(store.open_session.last_seen_ms, nowMs),
      },
    };
  }
  return {
    ...store,
    open_session: {
      start_ms: nowMs,
      last_seen_ms: nowMs,
      mode,
    },
  };
}

/**
 * Refresh the heartbeat timestamp of an open session so a sudden crash
 * records a realistic end time on next startup.
 */
export function touchOpenSession(
  store: ConnectionHistoryStore,
  nowMs: number,
): ConnectionHistoryStore {
  if (!store.enabled || !store.open_session) return store;
  return {
    ...store,
    open_session: {
      ...store.open_session,
      last_seen_ms: Math.max(store.open_session.last_seen_ms, nowMs),
    },
  };
}

/**
 * Close the open session and append it to entries.
 * If monotonicDurationMs is provided (from performance.now()), it is used so
 * wall-clock jumps cannot produce negative or wildly skewed durations.
 */
export function endHistorySession(
  store: ConnectionHistoryStore,
  reason: HistoryEndReason,
  nowMs: number,
  monotonicDurationMs?: number,
): ConnectionHistoryStore {
  if (!store.open_session) return store;
  const open = store.open_session;
  const wallDelta = Math.max(0, nowMs - open.start_ms);
  const durationMs =
    typeof monotonicDurationMs === "number" && Number.isFinite(monotonicDurationMs)
      ? Math.max(0, Math.round(monotonicDurationMs))
      : wallDelta;
  const endMs = Math.max(open.start_ms, nowMs);
  const entry: HistoryEntry = {
    start_ms: open.start_ms,
    end_ms: endMs,
    duration_ms: durationMs,
    mode: open.mode,
    end_reason: reason,
  };
  return {
    ...store,
    open_session: null,
    entries: trimHistoryEntries([entry, ...store.entries], nowMs),
  };
}

/**
 * If the app crashed or was killed while connected, close the leftover open
 * session as "lost" at its last seen timestamp.
 */
export function closeOpenSessionOnStartup(
  store: ConnectionHistoryStore,
  nowMs: number,
): { store: ConnectionHistoryStore; changed: boolean } {
  if (!store.open_session) {
    const trimmed = trimHistoryEntries(store.entries, nowMs);
    const changed = trimmed.length !== store.entries.length;
    return { store: changed ? { ...store, entries: trimmed } : store, changed };
  }
  const open = store.open_session;
  const endMs = Math.max(open.start_ms, open.last_seen_ms);
  const durationMs = Math.max(0, endMs - open.start_ms);
  const entry: HistoryEntry = {
    start_ms: open.start_ms,
    end_ms: endMs,
    duration_ms: durationMs,
    mode: open.mode,
    end_reason: "lost",
  };
  return {
    store: {
      ...store,
      open_session: null,
      entries: trimHistoryEntries([entry, ...store.entries], nowMs),
    },
    changed: true,
  };
}

export function clearHistory(store: ConnectionHistoryStore): ConnectionHistoryStore {
  return {
    enabled: store.enabled,
    open_session: null,
    entries: [],
  };
}

export function formatHistoryDuration(durationMs: number, lang: BillingLang): string {
  const safe = Math.max(0, Math.floor(durationMs / 1000));
  if (safe < 60) {
    return lang === "es" ? "< 1 min" : "< 1m";
  }
  const totalMinutes = Math.floor(safe / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return lang === "es" ? `${minutes} min` : `${minutes}m`;
  }
  if (minutes === 0) {
    return `${hours}h`;
  }
  return lang === "es" ? `${hours} h ${minutes} min` : `${hours}h ${minutes}m`;
}

export function formatHistoryTimestamp(startMs: number, lang: BillingLang): string {
  try {
    const locale = lang === "es" ? "es-ES" : "en-US";
    return new Date(startMs).toLocaleString(locale, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return new Date(startMs).toISOString().slice(0, 16).replace("T", " ");
  }
}

export type ConnectionHistoryCopy = {
  navLabel: string;
  navNote: string;
  eyebrow: string;
  title: string;
  back: string;
  toggleTitle: string;
  toggleBody: string;
  modeDirect: string;
  modeStealth: string;
  reasonUser: string;
  reasonLost: string;
  emptyOff: string;
  emptyOn: string;
  deleteBtn: string;
  deleteConfirmTitle: string;
  deleteConfirmBody: string;
  deleteConfirmAction: string;
  cancel: string;
  disableAskTitle: string;
  disableAskBody: string;
  disableKeep: string;
  disableDelete: string;
  footer: string;
  saveError: string;
};

const EN_COPY: ConnectionHistoryCopy = {
  navLabel: "Connection history",
  navNote: "Off by default · stored only here",
  eyebrow: "CONNECTION",
  title: "Connection history",
  back: "Back",
  toggleTitle: "Keep a connection history on this device",
  toggleBody: "Records when you connected, which mode was used, and how long each session lasted. Keeps up to 200 sessions from the last 90 days.",
  modeDirect: "Direct",
  modeStealth: "Stealth",
  reasonUser: "You disconnected",
  reasonLost: "Connection lost",
  emptyOff: "Connection history is off. Nothing is recorded until you turn it on.",
  emptyOn: "No sessions recorded yet.",
  deleteBtn: "Delete history",
  deleteConfirmTitle: "Delete connection history?",
  deleteConfirmBody: "This removes all saved connection records from this device.",
  deleteConfirmAction: "Delete history",
  cancel: "Cancel",
  disableAskTitle: "Delete saved history?",
  disableAskBody: "Connection history is now off. Do you also want to delete the sessions already saved on this device?",
  disableKeep: "Keep saved sessions",
  disableDelete: "Delete history",
  footer: "Stored only on this device. Never sent to VeritasVPN.",
  saveError: "Couldn't update connection history on this device. Try again.",
};

const ES_COPY: ConnectionHistoryCopy = {
  navLabel: "Historial de conexiones",
  navNote: "Desactivado por defecto · solo en este dispositivo",
  eyebrow: "CONEXIÓN",
  title: "Historial de conexiones",
  back: "Volver",
  toggleTitle: "Guardar historial de conexiones en este dispositivo",
  toggleBody: "Registra cuándo te conectaste, qué modo usaste y cuánto duró cada sesión. Guarda hasta 200 sesiones de los últimos 90 días.",
  modeDirect: "Directo",
  modeStealth: "Stealth",
  reasonUser: "Te desconectaste",
  reasonLost: "Conexión perdida",
  emptyOff: "El historial de conexiones está desactivado. No se guarda nada hasta que lo actives.",
  emptyOn: "Todavía no hay sesiones registradas.",
  deleteBtn: "Eliminar historial",
  deleteConfirmTitle: "¿Eliminar el historial de conexiones?",
  deleteConfirmBody: "Esto borra todos los registros de conexión guardados en este dispositivo.",
  deleteConfirmAction: "Eliminar historial",
  cancel: "Cancelar",
  disableAskTitle: "¿Eliminar el historial guardado?",
  disableAskBody: "El historial de conexiones quedó desactivado. ¿También quieres borrar las sesiones guardadas en este dispositivo?",
  disableKeep: "Mantener sesiones",
  disableDelete: "Eliminar historial",
  footer: "Guardado solo en este dispositivo. Nunca se envía a VeritasVPN.",
  saveError: "No se pudo actualizar el historial de conexiones en este dispositivo. Inténtalo de nuevo.",
};

export function connectionHistoryCopy(lang: BillingLang): ConnectionHistoryCopy {
  return lang === "es" ? ES_COPY : EN_COPY;
}
