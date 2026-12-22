// Billing screen copy for the Linux app, English and Spanish (plan B2c).
// Billing screens only; the rest of the app stays as it is.
// The language choice is saved on this device only (localStorage "veritas-lang").
// With no saved choice, a system language starting with "es" gets Spanish.

export type BillingLang = "en" | "es";
export const LANG_STORAGE_KEY = "veritas-lang";

const en = {
  current_plan: "CURRENT PLAN",
  checking_subscription: "Checking subscription…",
  premium: "Premium",
  payment_pending: "Payment pending",
  no_active_subscription: "No active subscription",
  expires_label: "PREMIUM ACCESS EXPIRES",
  expires_on: "Expires on {date}",
  period_end_fallback: "the end of your current billing period",
  refresh: "Refresh",
  pending_received: "Payment received",
  pending_waiting: "Waiting for payment",
  pending_checking: "Checking payment",
  payment_state_awaiting_payment: "Waiting for your Bitcoin payment.",
  payment_state_awaiting_confirmation: "Payment received. Premium activates after the required Bitcoin confirmation.",
  payment_state_checking: "Premium activates automatically after Bitcoin confirms.",
  plan_title: "Premium",
  current_pill: "CURRENT",
  per_year: "/year",
  per_month: "/month",
  feature_egress: "Paraguay WireGuard egress",
  feature_devices: "Up to 5 VPN devices",
  feature_checkout: "Private Bitcoin checkout",
  feature_access: "Chrome, Android, and Linux access",
  monthly: "Monthly",
  monthly_detail: "$3 / 30 days",
  annual: "Annual",
  annual_detail: "$30 / 365 days",
  pay_privately: "Pay privately",
  pay_copy: "Complete checkout securely inside VeritasVPN. Premium activates automatically after confirmation.",
  opening_checkout: "Opening Bitcoin checkout…",
  pay_with_bitcoin: "Pay with Bitcoin",
  premium_active: "Premium is active",
  cancellation_scheduled: "Cancellation scheduled",
  cancellation_scheduled_detail: "Your VPN remains active until {date}. After that, Premium ends automatically. You can add more time now or after it ends.",
  cancel_at_end: "Cancel at period end",
  add_more_time: "Add more time",
  extend_starts_on: "New time starts on {date}.",
  extend_cap_reached: "You already have Premium until {date}. You can add more time from {available_from}.",
  pending_extension_title: "Extra time payment pending",
  schedule_cancellation: "Schedule cancellation?",
  schedule_cancellation_detail: "Your VPN will stay active until {date}. After that date, Premium will end and you will not be charged again.",
  keep_premium: "Keep Premium",
  scheduling: "Scheduling…",
  confirm_cancellation: "Confirm cancellation",
  history_title: "Purchase history",
  history_sub: "Bitcoin payments recorded for this account.",
  history_empty: "No past payments yet.",
  history_loading: "Loading purchase history…",
  history_failed: "Purchase history could not be loaded.",
  history_not_sent: "This billing service has not sent purchase history yet.",
  plan_annual: "Annual",
  plan_monthly: "Monthly",
  purchase_confirmed: "Confirmed",
  purchase_pending: "Pending",
  purchase_failed: "Failed",
  purchase_refunded: "Refunded",
  status_fallback: "Could not load your subscription. Please try again in a few minutes.",
  checkout_fallback: "We could not start the Bitcoin checkout. Please try again in a few minutes.",
  cancel_fallback: "Could not cancel your subscription. Please try again in a few minutes.",
  generic: "Something went wrong. Please try again in a few minutes.",
  unreachable: "Can't reach VeritasVPN servers right now. Please check your internet connection or try again in a few minutes.",
  timeout: "VeritasVPN's server didn't respond in time. Check your internet connection and try again.",
  offline: "No internet connection. Check your network and try again.",
  bitcoin_syncing: "Bitcoin payments are paused for a few minutes while the Bitcoin network syncs. Please try again shortly.",
  wallet_not_ready: "Bitcoin payments are not available right now. Please try again in a few minutes.",
  stablecoin_off: "USDC and USDT checkout is temporarily unavailable. Please try again later or contact contact@veritasvpn.cloud.",
  play_auto_renewing: "Your Google Play subscription renews automatically. Cancel it in Google Play before paying another way.",
  play_on_hold: "Your Google Play subscription is on hold. Fix the payment in Google Play first.",
  renew_too_far: "You already have as much Premium time as you can hold ahead. You can add more closer to your end date.",
  payment_confirming: "Your last payment is still being confirmed. Please wait for it to finish.",
  invalid_request: "That request could not be processed. Please refresh and try again.",
  session_expired: "Your session expired. Please sign in again.",
  checkout_failed: "We could not start the Bitcoin checkout. Please try again in a few minutes.",
  status_failed: "We could not load your subscription. Please try again in a few minutes.",
  cancel_failed: "We could not cancel your subscription. Please try again in a few minutes.",
  settings_language: "Billing language",
  settings_language_note: "Language of the Account and billing screens",
  // Stablecoin checkout (B9). Shown only when /methods offers USDC or USDT.
  pay_choice_label: "Choose how to pay",
  pay_choice_bitcoin: "Bitcoin",
  pay_choice_usdc: "USDC (Solana)",
  pay_choice_usdt: "USDT (Solana)",
  pay_choice_stablecoin_note: "Pay from a Solana wallet. No email needed.",
  opening_stablecoin_checkout: "Opening USDC or USDT checkout…",
  pay_with_stablecoin: "Pay with {asset} (Solana)",
  stablecoin_checkout_open: "The payment page is open in your browser. Premium activates automatically after the payment is confirmed.",
  stablecoin_checkout_failed: "We could not start the USDC or USDT checkout. Please try again in a few minutes.",
  checkout_not_opened: "We could not open the payment page. Please try again in a few minutes.",
  review_overpaid: "We received more than the price. Your Premium time was added once. Overpayments are not refunded automatically. If you have a question, contact us at contact@veritasvpn.cloud.",
  review_unmatched: "We received a payment we could not match to your order. Please contact us at contact@veritasvpn.cloud.",
} as const;

export type BillingCopyKey = keyof typeof en;

const es: Record<BillingCopyKey, string> = {
  current_plan: "PLAN ACTUAL",
  checking_subscription: "Comprobando la suscripción…",
  premium: "Premium",
  payment_pending: "Pago pendiente",
  no_active_subscription: "Sin suscripción activa",
  expires_label: "EL ACCESO PREMIUM VENCE",
  expires_on: "Vence el {date}",
  period_end_fallback: "el final de tu periodo de facturación actual",
  refresh: "Actualizar",
  pending_received: "Pago recibido",
  pending_waiting: "Esperando el pago",
  pending_checking: "Comprobando el pago",
  payment_state_awaiting_payment: "Esperando tu pago en Bitcoin.",
  payment_state_awaiting_confirmation: "Pago recibido. Premium se activa después de la confirmación de Bitcoin necesaria.",
  payment_state_checking: "Premium se activa automáticamente cuando Bitcoin confirma el pago.",
  plan_title: "Premium",
  current_pill: "ACTUAL",
  per_year: "/año",
  per_month: "/mes",
  feature_egress: "Salida WireGuard desde Paraguay",
  feature_devices: "Hasta 5 dispositivos VPN",
  feature_checkout: "Pago privado en Bitcoin",
  feature_access: "Acceso desde Chrome, Android y Linux",
  monthly: "Mensual",
  monthly_detail: "$3 / 30 días",
  annual: "Anual",
  annual_detail: "$30 / 365 días",
  pay_privately: "Paga de forma privada",
  pay_copy: "Completa el pago de forma segura dentro de VeritasVPN. Premium se activa automáticamente después de la confirmación.",
  opening_checkout: "Abriendo el pago en Bitcoin…",
  pay_with_bitcoin: "Pagar con Bitcoin",
  premium_active: "Premium está activo",
  cancellation_scheduled: "Cancelación programada",
  cancellation_scheduled_detail: "Tu VPN sigue activa hasta el {date}. Después, Premium termina automáticamente. Puedes añadir más tiempo ahora o después de que termine.",
  cancel_at_end: "Cancelar al final del periodo",
  add_more_time: "Añadir más tiempo",
  extend_starts_on: "El tiempo nuevo empieza el {date}.",
  extend_cap_reached: "Ya tienes Premium hasta el {date}. Podrás añadir más tiempo a partir del {available_from}.",
  pending_extension_title: "Pago de tiempo adicional pendiente",
  schedule_cancellation: "¿Programar la cancelación?",
  schedule_cancellation_detail: "Tu VPN seguirá activa hasta el {date}. Después de esa fecha, Premium terminará y no se te volverá a cobrar.",
  keep_premium: "Mantener Premium",
  scheduling: "Programando…",
  confirm_cancellation: "Confirmar cancelación",
  history_title: "Historial de compras",
  history_sub: "Pagos en Bitcoin registrados para esta cuenta.",
  history_empty: "Todavía no hay pagos anteriores.",
  history_loading: "Cargando el historial de compras…",
  history_failed: "No se pudo cargar el historial de compras.",
  history_not_sent: "El servicio de facturación aún no ha enviado el historial de compras.",
  plan_annual: "Anual",
  plan_monthly: "Mensual",
  purchase_confirmed: "Confirmado",
  purchase_pending: "Pendiente",
  purchase_failed: "Fallido",
  purchase_refunded: "Reembolsado",
  status_fallback: "No se pudo cargar tu suscripción. Inténtalo de nuevo en unos minutos.",
  checkout_fallback: "No pudimos iniciar el pago en Bitcoin. Inténtalo de nuevo en unos minutos.",
  cancel_fallback: "No se pudo cancelar tu suscripción. Inténtalo de nuevo en unos minutos.",
  generic: "Algo salió mal. Inténtalo de nuevo en unos minutos.",
  unreachable: "No se puede conectar con los servidores de VeritasVPN en este momento. Revisa tu conexión a internet o inténtalo de nuevo en unos minutos.",
  timeout: "El servidor de VeritasVPN no respondió a tiempo. Revisa tu conexión a internet e inténtalo de nuevo.",
  offline: "Sin conexión a internet. Revisa tu red e inténtalo de nuevo.",
  bitcoin_syncing: "Los pagos en Bitcoin están en pausa unos minutos mientras se sincroniza la red de Bitcoin. Inténtalo de nuevo en breve.",
  wallet_not_ready: "Los pagos en Bitcoin no están disponibles en este momento. Inténtalo de nuevo en unos minutos.",
  stablecoin_off: "El pago con USDC y USDT no está disponible temporalmente. Inténtalo de nuevo más tarde o escríbenos a contact@veritasvpn.cloud.",
  play_auto_renewing: "Tu suscripción de Google Play se renueva automáticamente. Cancélala en Google Play antes de pagar de otra forma.",
  play_on_hold: "Tu suscripción de Google Play está en espera. Corrige el pago en Google Play primero.",
  renew_too_far: "Ya tienes todo el tiempo Premium que puedes acumular por adelantado. Podrás añadir más cuando se acerque tu fecha de finalización.",
  payment_confirming: "Tu último pago todavía se está confirmando. Espera a que termine.",
  invalid_request: "No se pudo procesar esa solicitud. Actualiza e inténtalo de nuevo.",
  session_expired: "Tu sesión expiró. Inicia sesión de nuevo.",
  checkout_failed: "No pudimos iniciar el pago en Bitcoin. Inténtalo de nuevo en unos minutos.",
  status_failed: "No pudimos cargar tu suscripción. Inténtalo de nuevo en unos minutos.",
  cancel_failed: "No pudimos cancelar tu suscripción. Inténtalo de nuevo en unos minutos.",
  settings_language: "Idioma de facturación",
  settings_language_note: "Idioma de las pantallas de Cuenta y facturación",
  pay_choice_label: "Elige cómo pagar",
  pay_choice_bitcoin: "Bitcoin",
  pay_choice_usdc: "USDC (Solana)",
  pay_choice_usdt: "USDT (Solana)",
  pay_choice_stablecoin_note: "Paga desde una billetera de Solana. No necesitas correo electrónico.",
  opening_stablecoin_checkout: "Abriendo el pago con USDC o USDT…",
  pay_with_stablecoin: "Pagar con {asset} (Solana)",
  stablecoin_checkout_open: "La página de pago está abierta en tu navegador. Premium se activa automáticamente cuando se confirma el pago.",
  stablecoin_checkout_failed: "No pudimos iniciar el pago con USDC o USDT. Inténtalo de nuevo en unos minutos.",
  checkout_not_opened: "No pudimos abrir la página de pago. Inténtalo de nuevo en unos minutos.",
  review_overpaid: "Recibimos más del precio. Tu tiempo Premium se añadió una sola vez. Los pagos en exceso no se reembolsan automáticamente. Si tienes alguna pregunta, escríbenos a contact@veritasvpn.cloud.",
  review_unmatched: "Recibimos un pago que no pudimos asociar a tu pedido. Escríbenos a contact@veritasvpn.cloud.",
};

export const BILLING_COPY: Record<BillingLang, Record<BillingCopyKey, string>> = { en, es };

export function normalizeLang(value: unknown): BillingLang | null {
  return value === "en" || value === "es" ? value : null;
}

/** Saved choice wins; otherwise Spanish when the system language starts with "es". */
export function pickBillingLang(saved: unknown, systemLanguages: readonly (string | undefined)[] | string | undefined): BillingLang {
  const chosen = normalizeLang(saved);
  if (chosen) return chosen;
  const list = Array.isArray(systemLanguages) ? systemLanguages : [systemLanguages as string | undefined];
  const first = list.find((l) => typeof l === "string" && l.trim() !== "");
  return first && first.trim().toLowerCase().startsWith("es") ? "es" : "en";
}

function readSaved(): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(LANG_STORAGE_KEY) : null;
  } catch {
    return null;
  }
}

function systemLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  return navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language];
}

let current: BillingLang = pickBillingLang(readSaved(), systemLanguages());
const listeners = new Set<() => void>();

export function getBillingLang(): BillingLang {
  return current;
}

export function setBillingLang(lang: BillingLang): void {
  if (!normalizeLang(lang)) return;
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    // Storage unavailable: the choice still applies for this session.
  }
  if (lang !== current) {
    current = lang;
    listeners.forEach((fn) => fn());
  }
}

export function subscribeBillingLang(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Locale for billing dates. */
export function billingDateLocale(): string | undefined {
  return current === "es" ? "es-419" : "en";
}

export function bt(key: BillingCopyKey, vars?: Record<string, string>): string {
  let text: string = BILLING_COPY[current][key] ?? en[key];
  if (vars) {
    for (const [name, value] of Object.entries(vars)) text = text.split(`{${name}}`).join(value);
  }
  return text;
}

/** Format the plain sentence for extend_block_reason in the current billing language (plan B4a). */
export function formatExtendBlockReason(
  reason: string | undefined,
  currentPeriodEnd: string | undefined,
  availableFrom: string | null | undefined,
  formatDate: (iso?: string | null) => string,
): string {
  if (!reason) return "";
  if (reason === "renew_too_far") {
    const endDate = formatDate(currentPeriodEnd);
    const availDate = formatDate(availableFrom);
    if (endDate && availDate) {
      return bt("extend_cap_reached", { date: endDate, available_from: availDate });
    }
    return bt("renew_too_far");
  }
  switch (reason) {
    case "play_auto_renewing":
      return bt("play_auto_renewing");
    case "play_on_hold":
      return bt("play_on_hold");
    case "payment_confirming":
      return bt("payment_confirming");
    default:
      return bt("generic");
  }
}
