// Trusted Wi-Fi reminder (Linux). Pure decision logic.
// HARD RULE: never connects, disconnects, or switches Direct/Stealth / networks.
// Returns only SHOW / SKIP_* decisions. Trusted SSIDs are stored as salted hashes.

import type { BillingLang } from "./billingCopy";

export type TrustedWifiStore = {
  enabled: boolean;
  salt: string;
  trusted: string[];
};

export type WifiReminderDecision =
  | "SHOW"
  | "SKIP_TRUSTED"
  | "SKIP_CONNECTED"
  | "SKIP_DISABLED"
  | "SKIP_ALREADY_SHOWN"
  | "SKIP_NO_SSID";

export function emptyTrustedWifiStore(): TrustedWifiStore {
  return { enabled: false, salt: "", trusted: [] };
}

export function ensureWifiSalt(store: TrustedWifiStore): TrustedWifiStore {
  if (store.salt) return store;
  const salt =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `vwifi-${Date.now().toString(36)}`;
  return { ...store, salt };
}

/** Stable salted hash of an SSID. Never stores the SSID itself. */
export async function hashSsid(salt: string, ssid: string): Promise<string> {
  const payload = `${salt}:${ssid.trim()}`;
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const data = new TextEncoder().encode(payload);
    const digest = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // Fallback for non-crypto test environments
  let h = 0;
  for (let i = 0; i < payload.length; i++) {
    h = (Math.imul(31, h) + payload.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export async function decideWifiReminder(input: {
  enabled: boolean;
  vpnConnected: boolean;
  ssid: string | null;
  trustedHashes: string[];
  salt: string;
  lastShownHash: string | null;
}): Promise<{ decision: WifiReminderDecision; hash: string | null }> {
  if (!input.enabled) return { decision: "SKIP_DISABLED", hash: null };
  if (input.vpnConnected) return { decision: "SKIP_CONNECTED", hash: null };
  const ssid = (input.ssid || "").trim();
  if (!ssid) return { decision: "SKIP_NO_SSID", hash: null };
  const hash = await hashSsid(input.salt, ssid);
  if (input.trustedHashes.includes(hash)) return { decision: "SKIP_TRUSTED", hash };
  if (input.lastShownHash === hash) return { decision: "SKIP_ALREADY_SHOWN", hash };
  return { decision: "SHOW", hash };
}

export async function trustSsid(store: TrustedWifiStore, ssid: string): Promise<TrustedWifiStore> {
  const withSalt = ensureWifiSalt(store);
  const hash = await hashSsid(withSalt.salt, ssid);
  if (withSalt.trusted.includes(hash)) return withSalt;
  return { ...withSalt, trusted: [...withSalt.trusted, hash] };
}

export function removeTrustedHash(store: TrustedWifiStore, hash: string): TrustedWifiStore {
  return { ...store, trusted: store.trusted.filter((h) => h !== hash) };
}

export function clearTrustedList(store: TrustedWifiStore): TrustedWifiStore {
  return { ...store, trusted: [] };
}

export type TrustedWifiCopy = {
  navLabel: string;
  navNote: string;
  eyebrow: string;
  title: string;
  back: string;
  toggleTitle: string;
  toggleBody: string;
  listTitle: string;
  emptyTrusted: string;
  remove: string;
  clearList: string;
  clearConfirmTitle: string;
  clearConfirmBody: string;
  clearConfirmAction: string;
  cancel: string;
  notifTitle: string;
  notifBody: string;
  notifOpen: string;
  notifTrust: string;
  permissionHint: string;
  footer: string;
  saveError: string;
};

const EN_COPY: TrustedWifiCopy = {
  navLabel: "Trusted Wi-Fi",
  navNote: "Reminders only · never auto-connects",
  eyebrow: "CONNECTION",
  title: "Trusted Wi-Fi",
  back: "Back",
  toggleTitle: "Remind me on untrusted Wi-Fi",
  toggleBody: "When you join a Wi-Fi network that is not trusted and the VPN is off, show a desktop notification. It never connects by itself.",
  listTitle: "Trusted networks",
  emptyTrusted: "No trusted networks yet. Use Trust this network from a reminder, or leave the list empty.",
  remove: "Remove",
  clearList: "Clear trusted list",
  clearConfirmTitle: "Clear trusted Wi-Fi list?",
  clearConfirmBody: "This removes every trusted network from this device. Reminders will show again on those networks.",
  clearConfirmAction: "Clear list",
  cancel: "Cancel",
  notifTitle: "Untrusted Wi-Fi",
  notifBody: "You joined a Wi-Fi network that is not trusted. Open VeritasVPN if you want to connect.",
  notifOpen: "Open VeritasVPN",
  notifTrust: "Trust this network",
  permissionHint: "Desktop notifications are off. Turn them on in your system settings to get Wi-Fi reminders.",
  footer: "Trusted networks are stored only on this device as salted hashes. Never sent to VeritasVPN.",
  saveError: "Couldn't update trusted Wi-Fi settings on this device. Try again.",
};

const ES_COPY: TrustedWifiCopy = {
  navLabel: "Wi-Fi de confianza",
  navNote: "Solo avisos · nunca se conecta solo",
  eyebrow: "CONEXIÓN",
  title: "Wi-Fi de confianza",
  back: "Volver",
  toggleTitle: "Avisarme en redes Wi-Fi no confiables",
  toggleBody: "Cuando te unas a una red Wi-Fi que no es de confianza y la VPN esté desconectada, se mostrará una notificación. Nunca se conecta sola.",
  listTitle: "Redes de confianza",
  emptyTrusted: "Todavía no hay redes de confianza. Usa Confiar en esta red desde un aviso, o deja la lista vacía.",
  remove: "Quitar",
  clearList: "Vaciar lista de confianza",
  clearConfirmTitle: "¿Vaciar la lista de Wi-Fi de confianza?",
  clearConfirmBody: "Esto elimina todas las redes de confianza de este dispositivo. Los avisos volverán a mostrarse en esas redes.",
  clearConfirmAction: "Vaciar lista",
  cancel: "Cancelar",
  notifTitle: "Wi-Fi no confiable",
  notifBody: "Te uniste a una red Wi-Fi que no es de confianza. Abre VeritasVPN si quieres conectarte.",
  notifOpen: "Abrir VeritasVPN",
  notifTrust: "Confiar en esta red",
  permissionHint: "Las notificaciones de escritorio están desactivadas. Actívalas en la configuración del sistema para recibir avisos de Wi-Fi.",
  footer: "Las redes de confianza se guardan solo en este dispositivo como hashes con sal. Nunca se envían a VeritasVPN.",
  saveError: "No se pudo actualizar la configuración de Wi-Fi de confianza en este dispositivo. Inténtalo de nuevo.",
};

export function trustedWifiCopy(lang: BillingLang): TrustedWifiCopy {
  return lang === "es" ? ES_COPY : EN_COPY;
}
