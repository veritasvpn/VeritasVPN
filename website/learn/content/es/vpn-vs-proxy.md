---
title: VPN vs proxy
description: En qué se diferencian las VPN y los proxies en alcance, cifrado y las amenazas que realmente resuelven.
category: compare
slug: vpn-vs-proxy
en_slug: vpn-vs-proxy
related: [que-es-una-vpn, vpn-vs-tor, como-elegir-una-vpn]
updated: 2026-12-24
lede: Un proxy reenvía el tráfico de algunas aplicaciones; una VPN normalmente protege con cifrado todo el camino del dispositivo hasta un punto del túnel.
---

## Un proxy en un minuto

Un proxy HTTP o SOCKS acepta conexiones de una app y las retransmite. Solo las apps configuradas para usar el proxy envían tráfico por ese camino. Que la conexión al proxy vaya cifrada depende del protocolo (un proxy HTTPS no es lo mismo que un proxy HTTP simple).

Las extensiones de navegador que «cambian tu IP» suelen ser proxies.

## Una VPN en un minuto

Una VPN instala una interfaz de red virtual y envía el tráfico que coincide por un túnel cifrado; normalmente, el de **todas las apps**, salvo que uses túnel dividido. Ver [¿Qué es una VPN?](/es/learn/que-es-una-vpn).

## Tabla comparativa (modelo mental)

- **Alcance**: proxy, por app; VPN, todo el sistema (lo habitual)
- **Cifrado**: proxy, opcional o variable; VPN, una función central hasta el proveedor
- **DNS**: fácil de configurar mal con proxies; las VPN deberían imponer sus resolutores
- **Kill switch**: poco común en proxies; esperable en clientes VPN serios

## Cuándo basta un proxy

Casos muy concretos: un solo navegador, poco en juego y un modelo de confianza que entiendes. Para el Wi-Fi de viaje y la protección de todo el dispositivo, una VPN es la opción más sólida por defecto.
