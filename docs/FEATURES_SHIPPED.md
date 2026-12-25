# Features shipped (source of truth)

Last updated: 2026-10-19

## Core VPN
- WireGuard on Linux desktop, Android, CLI; Chrome HTTP proxy extension
- Advertised UDP endpoint often public **443** (router → host **51820**)
- Optional **Stealth** (Android and Linux desktop): WireGuard over TLS/WebSocket (`wstunnel`) on TCP **443**. Both apps default to Auto, which uses UDP. If a network blocks it, the app suggests Stealth and does not switch on its own; Stealth is applied only when the user taps it. UDP only and Stealth always are in Settings → Connection → Stealth, separate from split tunnel. Reconnect from Home to apply. Not a claim of undetectability.
- Always-on private DNS gateway (while connected) with DoH upstreams + **Veritas Shield** categorized blocklists. Premium toggles (Settings → Veritas Shield on Android and Linux): Block malicious sites (default on: malware, phishing, scam, crypto), Block trackers (default on: the `trackers` category only, not merged into ads), Block ads (default off), Block adult sites (default off). Free accounts see Upgrade; the API returns 403. A saved toggle updates DNS for the current tunnel IP without rebuilding WireGuard. Peers with no saved flags keep Standard (malicious + trackers on; ads and adult off). Peers that already had the three-flag policy are migrated with block_trackers true. Legacy presets remain a compatibility alias. DNS NXDOMAIN only, not HTML ad stripping or in-page tracker removal. Well-known public DoH resolver IPs/hostnames blocked for peers; Prometheus has no query names (category labels only); UI blocked counts are per tunnel IP / session delta; ops allowlist via `DNS_SHIELD_ALLOWLIST`. Block notices name the site (adult notices do not) from a blocked name held in gateway memory for up to about 10 minutes and in Redis for about 2 minutes, keyed by tunnel IP, not written to disk; account category counts with no names are UTC day buckets for 8 days. Free accounts cannot connect, so they are not shown those counts. Notice preferences stay on the device
- Per-device bandwidth cap (~150 Mbps)
- 5 devices; Premium gate via BTCPay (Bitcoin)

## Client safety
- Linux: firewall + route kill switch mandatory while connected (no in-app off toggle)
- Android: The first Connect calls `VpnService.prepare` so VeritasVPN is registered in the system VPN list (and the allow dialog is shown when needed) before the Always-on gate. The tunnel stays blocked until system Always-on VPN and Block connections without VPN are enabled for VeritasVPN. Release builds on Android 12+ / HyperOS cannot read the hidden always-on package setting; detection then treats readable lockdown plus this app being the prepared VPN as both switches on, and still rejects another VPN such as Tailscale. The VPN list master switch is not required. The app explains why, deep-links to system VPN settings, and re-checks on resume. There is no in-app off toggle and no skip; apps cannot force the OS switches.
- Auto-reconnect always on (Linux desktop + Android); no user toggle
- Split tunnel: exclude LAN (desktop/Android); Android per-app bypass

## Account / site
- Anonymous Account ID + email accounts. On Android, signed-out sign-up (including an anonymous Account ID) reaches the security check while Always-on lockdown is on (0.2.94). Verify your email uses the same top bar as Account and Help, shows the address and a spam hint, offers Open email app, and waits 30 seconds before resend (0.2.95).
- Account dashboard: subscription, devices, downloads, security
- FAQ documents kill switch, split tunnel, and stealth
- Free website privacy checks at `/check/` (IP, DNS leak, VPN leak, browser reveal, breach, report)

## Not shipped
- Multi-hop / multi-region (needs more nodes)
- Dedicated IP add-on (needs extra public IPs)
- AmneziaWG / claim of undetectability

## Android Wi-Fi auto-connect, kill-switch status, Quick Settings tile
- Settings → Connection: "Auto-connect on Wi-Fi" (off by default). When on, VeritasVPN connects when the phone joins a new Wi-Fi network, even after Disconnect. The Wi-Fi networks connected at Disconnect (by Android network handle, no SSID, no location permission) do not reconnect while they stay connected. It needs sign-in, VPN consent, and Always-on VPN + Block connections without VPN, and uses the saved server and Direct/Stealth preference without switching.
- Settings → Connection: kill-switch status row for Always-on VPN and Block connections without VPN, with Open VPN settings. When the live service read is unavailable it never claims the kill switch is off.
- Optional Quick Settings tile to connect or disconnect.

## Android split tunnel: include-only mode
- Settings → Split tunnel has a mode selector: "Bypass selected apps" (exclude mode, the default, unchanged for existing users and their saved bypass list) and "Only selected apps use the VPN" (include-only). Each mode keeps its own app list.
- Include-only writes `IncludedApplications` (selected installed apps plus VeritasVPN itself, so the egress check can still bind to the VPN network); exclude writes `ExcludedApplications`. Never both.
- Empty-list guard: include-only with no selected app installed shows "Select at least one app…" and the tunnel stays a normal full tunnel instead of sending every app outside the VPN. The signed-out lockdown hold tun follows the same mode.
- Notice: with Android's "Block connections without VPN" on, apps outside the VPN may have no internet, depending on the phone and Android version. Needs a device check on the Xiaomi.
