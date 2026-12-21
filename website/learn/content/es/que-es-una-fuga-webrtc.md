---
title: Qué es una fuga WebRTC y cómo probarla
description: Cómo WebRTC puede exponer tu IP real aunque uses VPN, qué significan las direcciones mDNS .local y cómo comprobar tu navegador.
category: threats
slug: que-es-una-fuga-webrtc
en_slug: what-is-webrtc-leak
related: [que-es-una-fuga-dns, que-es-una-direccion-ip, que-es-un-kill-switch-vpn]
updated: 2026-12-21
lede: WebRTC permite llamadas de audio y video directo en el navegador, pero al negociar la conexión puede consultar servidores STUN y revelar una IP pública distinta a la de tu VPN.
---

## Por qué WebRTC puede filtrar tu IP

Para establecer conexiones rápidas entre navegadores, WebRTC recopila "candidatos ICE" (direcciones de red locales y públicas) usando servidores STUN. Si el navegador logra contactar un servidor STUN fuera del túnel VPN —o por una ruta IPv6 sin proteger— un sitio web puede leer esa dirección con unas pocas líneas de JavaScript.

## Qué es normal y qué es una fuga real

- **Candidatos `mDNS .local`:** los navegadores modernos ocultan tu IP local detrás de un nombre aleatorio terminado en `.local`. Eso no es una fuga.
- **Dirección server-reflexive igual a tu IP VPN:** si la dirección que devuelve STUN coincide con la salida de tu VPN, el tráfico STUN también fue por el túnel.
- **Dirección server-reflexive diferente a la IP VPN:** esa sí es una fuga WebRTC y puede exponer tu conexión real.

## Cómo probar WebRTC en segundos

Abre nuestra [prueba de fugas VPN](/es/check/vpn) con la VPN conectada. La herramienta compara tu IP pública HTTP, el resultado de IPv6, los resolutores DNS y los candidatos WebRTC en una sola pasada.

## Cómo reducir el riesgo

1. Usa un cliente VPN de túnel completo a nivel de sistema (en lugar de un simple proxy de navegador) con bloqueo de IPv6 cuando el túnel es IPv4 — así operan los clientes de VeritasVPN.
2. En Firefox puedes restringir WebRTC desde `about:config`, y en navegadores basados en Chromium puedes limitar la política de rutas de WebRTC a la interfaz predeterminada.
