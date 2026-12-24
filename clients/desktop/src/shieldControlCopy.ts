import type { BillingLang } from "./billingCopy";
import { getBillingLang } from "./billingCopy";
import type { ShieldMode } from "./shieldControl";

/** Veritas Shield master switch and pause strings. Existing Shield labels stay as they are. */
const COPY: Record<BillingLang, {
  masterTitle: string;
  masterSubtitle: string;
  state: Record<ShieldMode, string>;
  advanced: string;
  pause: string;
  pausedCountdown: (remaining: string) => string;
  resumeNow: string;
  offNotice: string;
  pausedNotice: string;
  updateFailed: string;
  syncPending: string;
}> = {
  en: {
    masterTitle: "Veritas Shield",
    masterSubtitle: "Turn all Shield protection off or back on. Your category choices are remembered.",
    state: { on: "On", off: "Off", paused: "Paused" },
    advanced: "ADVANCED",
    pause: "Pause for 10 minutes",
    pausedCountdown: (remaining) => `Paused — resumes in ${remaining}`,
    resumeNow: "Resume now",
    offNotice: "Veritas Shield is off. Malware and phishing protection is also off until you turn Shield back on.",
    pausedNotice: "Veritas Shield is paused. Malware and phishing protection is also paused until Shield resumes.",
    updateFailed: "Could not update Veritas Shield. Try again.",
    syncPending: "Saved on this device, but Veritas Shield could not reach the server yet. It will try again automatically.",
  },
  es: {
    masterTitle: "Veritas Shield",
    masterSubtitle: "Desactiva o vuelve a activar toda la protección de Shield. Se recuerdan tus categorías elegidas.",
    state: { on: "Activado", off: "Desactivado", paused: "En pausa" },
    advanced: "AVANZADO",
    pause: "Pausar por 10 minutos",
    pausedCountdown: (remaining) => `En pausa — se reanuda en ${remaining}`,
    resumeNow: "Reanudar ahora",
    offNotice: "Veritas Shield está desactivado. La protección contra malware y phishing también está desactivada hasta que vuelvas a activar Shield.",
    pausedNotice: "Veritas Shield está en pausa. La protección contra malware y phishing también está en pausa hasta que Shield se reanude.",
    updateFailed: "No se pudo actualizar Veritas Shield. Inténtalo de nuevo.",
    syncPending: "Guardado en este dispositivo, pero Veritas Shield aún no pudo comunicarse con el servidor. Lo intentará de nuevo automáticamente.",
  },
};

export function shieldControlCopy(lang: BillingLang = getBillingLang()) {
  return COPY[lang] ?? COPY.en;
}

export const SHIELD_CONTROL_COPY = COPY;
