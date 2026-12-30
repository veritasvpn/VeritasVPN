# Legacy CLI (`veritas`) — DO NOT SHIP

This directory contains the original Go CLI that builds a binary named `veritas`.
It is **unsafe to ship** and is kept only for historical reference until JPG
approves its removal.

Why it must not ship:
- It creates its own WireGuard tunnel with wireguard-go as root (`pkexec`),
  separate from the desktop app, so it can conflict with the desktop tunnel
  and its kill switch.
- It has no kill switch and no Stealth.
- It generates a new key and a new peer on every connect, which uses device slots.
- It prints raw Go errors (for example `registration failed: %v`).
- It saves the WireGuard private key and config in `~/.veritasvpn`.

## Supported replacement

Use the new `veritasvpn` CLI that ships with the Linux desktop packages
(`.deb` and AppImage). It controls the running desktop app over an owner-only
Unix socket and respects the app's kill switch, Stealth choice, and peer
lifecycle.

See `clients/linux-cli/` and the desktop control channel in
`clients/desktop/src-tauri/src/linux_control.rs`.

## CI note

The `Build CLI` job in `.github/workflows/ci.yml` still compiles this legacy
binary as a compile-check. It is **not** published on the downloads page or
attached to releases. New packaging installs only `veritasvpn` from
`clients/linux-cli`.
