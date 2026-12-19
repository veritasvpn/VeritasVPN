import { countRef, refTarget } from "../_lib/refs.js";

/**
 * GET /r/<slug>: 302 to a fixed internal page. Unknown slug -> /check/.
 * The query string is dropped and the target is always same-origin.
 */
export function onRequestGet(context) {
  const slug = context.params?.slug;
  const target = new URL(refTarget(slug), context.request.url);
  target.search = "";
  target.hash = "";
  if (context.request.method === "GET") countRef(context, slug);
  return new Response(null, {
    status: 302,
    headers: {
      Location: target.pathname,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export function onRequest(context) {
  const method = context.request.method;
  if (method === "GET" || method === "HEAD") return onRequestGet(context);
  return new Response(null, { status: 405, headers: { Allow: "GET, HEAD", "Cache-Control": "no-store" } });
}
