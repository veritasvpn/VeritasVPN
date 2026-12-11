# Free privacy check tools (`/check/`)

Static pages under `website/check/` plus Cloudflare Pages Functions under
`website/functions/api/check/`.

| Path | Role |
|------|------|
| `/check/` | Hub |
| `/check/ip.html` | Public IP via `/api/check/ip` + approximate OSM map |
| `/check/dns.html` | DNS leak probe via session + edns.ip-api.com hostnames |
| `/check/vpn.html` | IP, DNS, WebRTC, IPv6, and whether the address matches a published VeritasVPN exit |
| `/check/wifi.html` | What this connection shows to sites and to the network (current DNS probe, SNI, browser signals) |
| `/check/browser.html` | Local browser signals |
| `/check/breach.html` | Email breach corpus check via `/api/check/breach` |
| `/check/report.html` | Combined report, including the VeritasVPN exit comparison |
| `/es/check/` | Spanish mirrors of the hub and of every check page (`ip`, `dns`, `vpn`, `wifi`, `browser`, `breach`, `phishing`, `report`) |

## Privacy notes

- No account required.
- IP responses use Cloudflare request metadata and are not stored as profiles.
- DNS leak correlation currently uses short-lived hostnames on `edns.ip-api.com`
  (disclosed in UI + Privacy Policy). The Wi-Fi page uses that same probe.
  A self-hosted authoritative collector can replace this later.
- "Are you on VeritasVPN?" compares `/api/check/ip` with `expected_ip` from
  `api.veritasvpn.cloud/api/v1/status/egress`. The comparison accepts a list.
  A stale probe (older than 15 minutes, same rule as `/status`) or a failed
  probe says the page cannot tell. Nothing from that comparison is stored.
- Spanish strings for the check scripts live in `website/js/check-copy.en.js`
  and `website/js/check-copy.es.js`. The page `lang` attribute selects them.
  Every visible sentence the scripts print, including results and error messages, comes
  from those two files. Fixed English messages from our own endpoints map to a copy key in
  `check-common.js` (`describeCheckError`), so a visitor never sees a status code.
- Breach checks proxy XposedOrNot; Veritas does not store the submitted email.
