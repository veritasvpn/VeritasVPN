/**
 * Ops note: Cloudflare Pages must set TURNSTILE_SECRET_KEY (and optionally
 * ENVIRONMENT=production) for /api/check/breach and /api/check/site, plus
 * TOOLS_RATE_LIMIT_SECRET for /api/check/*. Also attach a WAF rate-limit
 * rule on /api/check/* as belt-and-suspenders alongside auth-svc Redis quotas.
 *
 * /api/check/site — DNS rebinding residual risk (plan v2, A3b):
 * A Cloudflare Worker/Pages Function cannot pin the resolved IP it connects to,
 * so a malicious host could answer with a public IP during our DoH check and a
 * different IP when fetch() connects.
 * Mitigations in place:
 * 1. DoH validation runs before every hop (initial URL and every manual redirect).
 * 2. Our own hostnames (veritasvpn.cloud, *.veritasvpn.cloud, veritasvpn.pages.dev,
 *    *.veritasvpn.pages.dev) are refused by name; the Dell is reachable only through
 *    Cloudflare Tunnel hostnames, not by IP.
 * 3. Cloudflare Worker egress does not route to our private networks.
 * 4. The response body is never returned raw — only derived facts (header presence,
 *    cookie names/flags without values, and third-party tag hosts).
 */
