---
title: Qué es un kill switch en una VPN y cómo evita fugas
description: Cómo funciona un kill switch cuando se cae la VPN, en qué se diferencia en Linux y Android y por qué evita que tu IP real quede expuesta.
category: protect
slug: que-es-un-kill-switch-vpn
en_slug: what-is-a-kill-switch
related: [que-es-wireguard, que-es-una-fuga-dns, que-es-una-fuga-webrtc]
updated: 2026-12-21
lede: Un kill switch bloquea automáticamente el acceso a internet si el túnel VPN se interrumpe, evitando que tus aplicaciones continúen enviando tráfico por tu conexión normal sin avisarte.
---

## Por qué una desconexión breve importa

Cuando cambias de Wi-Fi a datos móviles, el equipo sale de suspensión o hay un microcorte en la red, el túnel VPN puede tardar unos segundos en restablecerse. Sin un kill switch, el sistema operativo reenvía ese tráfico directamente por tu proveedor local, exponiendo tu IP real y tus consultas DNS durante esa ventana.

## Cómo funciona en cada plataforma

- **Linux (firewall fail-closed):** VeritasVPN aplica reglas de firewall mientras estás conectado para que ningún paquete salga fuera de la interfaz WireGuard (salvo la red local si habilitas split tunnel).
- **Android (VPN siempre activa + bloquear sin VPN):** el cliente exige activar en el sistema *VPN siempre activa* y *Bloquear conexiones sin VPN* antes de levantar el túnel, de modo que el propio sistema operativo impide fugas fuera de la VPN.
- **Bloqueo de IPv6:** como nuestra salida actual es IPv4, los clientes bloquean el tráfico IPv6 mientras estás conectado para impedir que escape por fuera del túnel.

## Cómo comprobar tu protección

Conéctate a la VPN y ejecuta nuestra [prueba de fugas VPN](/es/check/vpn) para verificar tu IP pública, DNS, WebRTC e IPv6 en una sola comprobación.
