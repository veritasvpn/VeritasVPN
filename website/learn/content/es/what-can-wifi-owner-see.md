---
title: Qué puede ver quien controla el Wi-Fi
description: Qué puede observar quien administra una red Wi-Fi, qué no puede ver y qué mueve una VPN en lugar de borrarlo.
category: threats
slug: what-can-wifi-owner-see
related: [is-public-wifi-safe, how-to-secure-your-wifi, vpn-logging-explained, what-is-dns-leak]
updated: 2026-12-09
lede: Quien opera la red ve metadatos de tu conexión. No tiene una ventana a cada app, y un sitio web no puede listar los otros dispositivos del lugar.
---

## De quién hablamos

"Quien controla el Wi-Fi" es quien administra el punto de acceso y, de salida, el ISP que transporta el tráfico. Un café, un hotel, una escuela o el administrador de tu propio router. No es una afirmación sobre cada persona sentada cerca, salvo que la red esté abierta. Para ese riesgo, lee [¿es seguro el Wi-Fi público?](/learn/is-public-wifi-safe.html) (en inglés). Para cerrar una red que tú administras, lee [cómo asegurar tu Wi-Fi](/learn/how-to-secure-your-wifi.html) (en inglés). Esta página no repite esos pasos.

## Lo que sí pueden ver

- **Que te uniste**, y más o menos cuántos datos mueves y cuándo
- **Las direcciones de destino** de las conexiones que no van dentro de un túnel VPN
- **El nombre del sitio**, a menudo, porque TLS todavía envía el nombre del servidor (SNI) en texto plano, salvo que el navegador use Encrypted Client Hello
- **Las consultas DNS**, cuando el resolutor habla DNS simple. Un resolutor del ISP es probable que esté en ese grupo. Un resolutor público puede estar cifrado, según el dispositivo. "Probable" es la palabra honesta
- **La dirección que usa tu tráfico** al salir de la red, que los sitios en ese camino también pueden ver

## Lo que no pueden ver

- El contenido de una página HTTPS
- El nombre de tu Wi-Fi, desde un sitio web. Este sitio no puede leerlo
- La lista de otros dispositivos, ni los registros del router. Eso se queda en un equipo que esta página no puede abrir
- Lo que escribiste dentro de una app cifrada, más allá del hecho de que hubo una conexión

## Qué cambia una VPN

Una VPN mueve buena parte de esa vista desde quien opera el Wi-Fi hacia quien opera la VPN. El café ve un túnel hacia el servidor VPN. El servidor VPN ve el tráfico que el túnel lleva, dentro de lo que ese proveedor de verdad registra. Lee [cómo se explica el registro de una VPN](/learn/vpn-logging-explained.html) y la [política de privacidad](/privacy.html), no un eslogan.

VeritasVPN tiene una salida en vivo, en Paraguay. Conectarte no te ubica en otro país. Este artículo no afirma que un sitio en particular se comporte de cierta forma sobre el túnel.

## Comprueba esta conexión

[¿Qué puede ver este Wi-Fi de ti?](/es/check/wifi.html) corre las comprobaciones que este sitio ya tiene: dirección, resolutores, WebRTC y si esta solicitud envió el nombre del sitio en texto plano. Conéctate y vuelve a ejecutarla si quieres un antes y un después. Es una foto, no una garantía completa.
