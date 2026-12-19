package handler

import (
	"encoding/json"
	"net/http"
)

// handleToolCount counts one anonymous short-link visit or tool run (plan A4).
// Only the signed Pages hop may call it, and only allowlisted names count.
func (h *HTTPHandler) handleToolCount(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodPost {
		writeHTTPError(w, 405, "method not allowed")
		return
	}
	var req struct {
		Name string `json:"name"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	if json.NewDecoder(r.Body).Decode(&req) != nil {
		writeHTTPError(w, 400, "invalid request")
		return
	}
	if !h.service.VerifyToolCountRequest(req.Name, r.Header.Get("X-Tool-Timestamp"), r.Header.Get("X-Tool-Signature")) {
		writeHTTPError(w, 401, "unauthorized")
		return
	}
	if err := h.service.CountTool(r.Context(), req.Name); err != nil {
		writeHTTPError(w, 503, "counter unavailable")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
