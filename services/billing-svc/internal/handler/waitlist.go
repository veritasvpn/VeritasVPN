package handler

import (
	"net/http"
	"time"
)

// handleWaitlist serves GET/POST/DELETE /api/v1/billing/waitlist (plan B1).
// The account comes only from the Bearer token; the request body is ignored,
// so no email or other data can be sent or stored.
func (h *BillingHandler) handleWaitlist(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	switch r.Method {
	case http.MethodGet, http.MethodPost, http.MethodDelete:
	default:
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
		return
	}
	uid, ok := h.requireUID(w, r)
	if !ok {
		return
	}
	now := time.Now().UTC()
	switch r.Method {
	case http.MethodGet:
		view, err := h.service.WaitlistStatus(r.Context(), uid, now)
		if err != nil {
			writeBillingErrorText(w, http.StatusServiceUnavailable, reasonStatusFailed, "The waitlist is unavailable right now. Please try again later.")
			return
		}
		writeJSON(w, http.StatusOK, view)
	case http.MethodPost:
		view, err := h.service.WaitlistJoin(r.Context(), uid, now)
		if err != nil {
			writeBillingErrorText(w, http.StatusServiceUnavailable, reasonStatusFailed, "We could not add you to the waitlist right now. Please try again later.")
			return
		}
		writeJSON(w, http.StatusOK, view)
	case http.MethodDelete:
		if err := h.service.WaitlistLeave(r.Context(), uid); err != nil {
			writeBillingErrorText(w, http.StatusServiceUnavailable, reasonStatusFailed, "We could not remove you from the waitlist right now. Please try again later.")
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"joined": false})
	}
}
