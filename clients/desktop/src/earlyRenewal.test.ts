import { describe, expect, it, afterEach } from "vitest";
import { getEarlyRenewalState } from "./billing";
import { bt, formatExtendBlockReason, setBillingLang } from "./billingCopy";

const fmtDate = (locale: string) => (iso?: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(locale, { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
};

describe("early renewal state and copy (plan B4a)", () => {
  afterEach(() => {
    setBillingLang("en");
  });

  it("allows extending active Premium when can_extend is true", () => {
    const state = getEarlyRenewalState({
      is_premium: true,
      can_extend: true,
      extend_block_reason: "",
      extend_available_from: null,
      pending_extension: false,
      payment_state: "settled",
    });
    expect(state.canExtend).toBe(true);
    expect(state.showCheckout).toBe(true);
    expect(state.blockReason).toBe("");
    expect(state.pendingExtension).toBe(false);
  });

  it("marks pending_extension when an extra time payment is pending", () => {
    const state = getEarlyRenewalState({
      is_premium: true,
      can_extend: true,
      extend_block_reason: "",
      extend_available_from: null,
      pending_extension: true,
      payment_state: "awaiting_payment",
    });
    expect(state.showCheckout).toBe(true);
    expect(state.pendingExtension).toBe(true);
    expect(bt("pending_extension_title")).toBe("Extra time payment pending");
    setBillingLang("es");
    expect(bt("pending_extension_title")).toBe("Pago de tiempo adicional pendiente");
  });

  it("hides checkout and formats cap-reached message with both dates in EN and ES", () => {
    const status = {
      is_premium: true,
      can_extend: false,
      extend_block_reason: "renew_too_far",
      current_period_end: "2029-04-01T00:00:00Z",
      extend_available_from: "2027-04-02T00:00:00Z",
    };
    const state = getEarlyRenewalState(status);
    expect(state.showCheckout).toBe(false);
    expect(state.blockReason).toBe("renew_too_far");

    setBillingLang("en");
    const enMsg = formatExtendBlockReason(state.blockReason, status.current_period_end, state.availableFrom, fmtDate("en"));
    expect(enMsg).toContain("You already have Premium until");
    expect(enMsg).toContain("You can add more time from");
    expect(enMsg).toContain("2029");
    expect(enMsg).toContain("2027");

    setBillingLang("es");
    const esMsg = formatExtendBlockReason(state.blockReason, status.current_period_end, state.availableFrom, fmtDate("es-419"));
    expect(esMsg).toContain("Ya tienes Premium hasta el");
    expect(esMsg).toContain("Podrás añadir más tiempo a partir del");
    expect(esMsg).toContain("2029");
    expect(esMsg).toContain("2027");
  });

  it("handles play_auto_renewing, play_on_hold, and payment_confirming in EN and ES", () => {
    for (const [reason, enSub, esSub] of [
      ["play_auto_renewing", "Google Play", "Google Play"],
      ["play_on_hold", "on hold", "en espera"],
      ["payment_confirming", "still being confirmed", "se está confirmando"],
    ] as const) {
      const state = getEarlyRenewalState({
        is_premium: reason !== "play_on_hold",
        can_extend: false,
        extend_block_reason: reason,
        extend_available_from: null,
      });
      expect(state.showCheckout).toBe(false);
      setBillingLang("en");
      expect(formatExtendBlockReason(reason, undefined, null, fmtDate("en"))).toContain(enSub);
      setBillingLang("es");
      expect(formatExtendBlockReason(reason, undefined, null, fmtDate("es-419"))).toContain(esSub);
    }
  });

  it("degrades gracefully for pre-B3 server responses without can_extend", () => {
    expect(getEarlyRenewalState({ is_premium: true, cancel_at_period_end: false }).showCheckout).toBe(false);
    expect(getEarlyRenewalState({ is_premium: true, cancel_at_period_end: true }).showCheckout).toBe(true);
  });
});
