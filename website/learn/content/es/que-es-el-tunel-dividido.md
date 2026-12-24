---
title: ¿Qué es el túnel dividido (split tunneling)?
description: Enviar parte del tráfico por la VPN y parte por fuera: por qué la gente lo quiere y cómo aumenta la superficie de fuga.
category: protect
slug: que-es-el-tunel-dividido
en_slug: what-is-split-tunneling
related: [que-es-un-kill-switch-vpn, como-funciona-una-vpn, que-es-una-vpn]
updated: 2026-12-24
lede: El túnel dividido permite que ciertas apps o destinos se salten la VPN para ganar velocidad o acceder a la red local, a costa de una mayor superficie de exposición.
---

## Por qué existe

El túnel completo es lo más sencillo para la privacidad. El túnel dividido ayuda cuando necesitas:

- Impresoras locales y NAS en tu red doméstica
- Una app bancaria que bloquea las IP de centros de datos
- Menos latencia en un juego mientras navegas de forma privada

## Formas que vas a encontrar

- **Excluir la red local**: los rangos privados se quedan en local.
- **Exclusión por app**: las apps de una lista se saltan el túnel (común en Android).
- **División inversa**: solo las rutas de una lista usan la VPN (menos común en apps de consumo).

## El costo para la privacidad

Cada exclusión es tráfico que las redes locales y tu proveedor de internet vuelven a ver. Combina el túnel dividido con un [kill switch](/es/learn/que-es-un-kill-switch-vpn) con cuidado: las reglas deben coincidir en qué está permitido.

## VeritasVPN

Los clientes de Android y Linux permiten excluir la red local y, en Android, excluir apps concretas. Vuelve a conectarte después de cambiar la configuración para que las rutas coincidan con lo que quieres.
