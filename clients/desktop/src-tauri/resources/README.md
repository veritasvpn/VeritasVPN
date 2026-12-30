# Bundled binaries (desktop)

## WireGuard (macOS + Linux)

The app ships a **userspace WireGuard** binary (`wireguard-go`) so customers only install VeritasVPN.

Rebuild (developers / CI):

```bash
./clients/desktop/scripts/bundle-wg-macos.sh   # macOS
./clients/desktop/scripts/bundle-wg-linux.sh   # Linux
```

## Stealth / wstunnel (Linux only)

Stealth mode wraps WireGuard in a TLS WebSocket via **wstunnel**. The Linux desktop client expects:

- Path: `resources/bin/wstunnel` (x86_64 ELF)
- Bundled via `bundle.resources` in `tauri.conf.json` (`resources/bin/**/*`)
- Runtime: `lib.rs` starts `wstunnel client` when `stealth_endpoint` is set

Fetch / refresh the binary before a Linux release build:

```bash
./clients/desktop/scripts/bundle-wstunnel-linux.sh
```

macOS builds reject stealth at connect time; the UI marks Stealth as **Linux only**.

## Useful information (AI)

- `resources/bin/wireguard-go` — userspace WG
- `resources/bin/wstunnel` — Linux stealth sidecar (omit or leave unused on macOS)
- Windows does not ship `resources/bin`: `tauri.windows.conf.json` replaces the resource list with the service, `wireguard.dll`, and `wstunnel.exe` under `service/`
- Before installing full-tunnel routes, bring-up **must** add a host route for the WG/stealth endpoint via the original default gateway
- Teardown must never use `set -e` so cleanup always finishes
- Do not tell end users to `brew install wireguard-tools`

## Linux CLI (veritasvpn)

The supported Linux CLI controls the running desktop app over an owner-only
Unix socket. It is built from `clients/linux-cli` and staged here before
packaging:

```bash
./clients/desktop/scripts/bundle-linux-cli.sh
```

Packaging maps this binary to `/usr/bin/veritasvpn` in the `.deb` and to
`usr/bin/veritasvpn` inside the AppImage. The legacy Go CLI in `clients/cli`
(`veritas`) must not be shipped.
