---
title: Qué es WireGuard y por qué es más rápido y simple
description: Cómo funciona el protocolo WireGuard, por qué tiene menos código que OpenVPN o IPsec y qué cambia en velocidad y batería.
category: basics
slug: que-es-wireguard
en_slug: what-is-wireguard
related: [que-es-un-kill-switch-vpn, politica-sin-registros-vpn, por-que-importa-la-ubicacion-del-servidor-vpn]
updated: 2026-12-21
lede: WireGuard es un protocolo VPN moderno diseñado para ser rápido, silencioso y fácil de auditar, con una base de código mucho más pequeña que OpenVPN o IPsec.
---

## Por qué importa tener menos código

Los protocolos VPN clásicos como OpenVPN o IPsec arrastran decenas de miles de líneas de código y docenas de combinaciones criptográficas heredadas. WireGuard reduce esa superficie a unos pocos miles de líneas y elige primitivas modernas fijas (Curve25519, ChaCha20-Poly1305, BLAKE2s).

Menos complejidad significa menos lugares donde esconder errores críticos y auditorías de seguridad mucho más manejables.

## Velocidad y consumo de batería

- **Reconexión casi instantánea:** al cambiar de Wi-Fi a datos móviles, el túnel se reanuda sin renegociaciones largas.
- **Menor sobrecarga:** aprovecha eficientemente el procesador del teléfono o del equipo, lo que mejora el rendimiento y reduce el consumo de batería.
- **Sin ruido innecesario:** cuando no envías paquetes, WireGuard permanece en silencio.

## Qué pasa en redes que bloquean UDP

WireGuard usa UDP por defecto. Algunas redes corporativas, hoteles o proveedores restringen tráfico UDP. Por eso VeritasVPN incluye el **modo Stealth** (en Android, Linux y Windows), que envuelve WireGuard dentro de un WebSocket TLS por el puerto 443 para parecerse al tráfico HTTPS habitual.

## WireGuard en VeritasVPN

VeritasVPN usa túneles WireGuard reales hacia nuestro nodo activo en [Paraguay](/es/vpn-paraguay), combinados con seguridad DNS [Veritas Shield](/es/learn/que-es-veritas-shield) y código fuente público bajo BSL 1.1 en GitHub.
