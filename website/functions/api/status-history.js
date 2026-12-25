import { loadHistory } from "../_lib/status-history.js";

// GET /api/status-history — same-origin, read-only. Always answers 200 with JSON;
// when history is not configured or not recorded yet, "available" is false and the
// status page shows a plain "history is still building" message.
export async function onRequestGet(context) {
  const body = await loadHistory(context.env, Date.now());
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=60",
      "x-content-type-options": "nosniff",
    },
  });
}
