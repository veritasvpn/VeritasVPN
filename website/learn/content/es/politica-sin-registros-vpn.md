---
title: Política sin registros en una VPN: qué es real y qué es marketing
description: Qué significa realmente no guardar logs en una VPN, qué metadatos técnicos existen siempre y cómo verificar las promesas de un proveedor.
category: basics
slug: politica-sin-registros-vpn
en_slug: vpn-logging-explained
related: [que-es-wireguard, que-es-una-fuga-dns, que-es-una-direccion-ip]
updated: 2026-12-21
lede: Casi todas las VPN prometen "cero registros", pero operar una red siempre requiere algún estado en memoria o datos de cuenta. La diferencia real está en qué se guarda en disco y si puedes verificarlo.
---

## Qué NO debería guardar una VPN privada

Una VPN centrada en privacidad no debe registrar ni conservar:

- Tu historial de navegación ni los sitios o direcciones IP de destino que visitas.
- Un registro de tus consultas DNS.
- El contenido de tu tráfico.
- Tu dirección IP pública real asociada a tus sesiones de navegación.

## Qué datos técnicos suelen existir de verdad

Ser honestos implica explicar también lo que sí existe:

- **Datos de cuenta y facturación:** si te registras con correo, ese correo se guarda; si eliges una [VPN sin correo](/es/vpn-sin-correo) con ID de cuenta y pagas con [Bitcoin o USDC/USDT](/es/vpn-bitcoin), reduces al mínimo los datos vinculados a tu identidad.
- **Metadatos mínimos de pares WireGuard:** clave pública del dispositivo, IP interna del túnel y última hora de handshake para mantener los límites de dispositivos activos.
- **Estado temporal en memoria:** necesario para enrutar paquetes mientras estás conectado.

## Cómo evaluar una afirmación "sin registros"

1. Lee la [página de Transparencia](/es/transparency) y la [Política de Privacidad](/es/privacy) — desconfía de textos vagos que dicen "no guardamos nada" sin explicar qué ocurre con pagos o soporte.
2. Revisa si el código de los clientes y del agente del servidor es público para inspeccionar.
3. Comprueba si publican un warrant canary actualizado y reconocen abiertamente si aún no tienen una auditoría externa (en VeritasVPN declaramos claramente que todavía no hay una auditoría independiente publicada).
