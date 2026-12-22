---
title: Qué es el DNS y quién ve lo que consultas
description: Cómo el sistema de nombres de dominio (DNS) convierte nombres en direcciones IP y quién se entera de los sitios que buscas.
category: basics
slug: que-es-dns
en_slug: what-is-dns
related: [que-es-una-fuga-dns, que-es-veritas-shield, que-es-una-direccion-ip]
updated: 2026-12-22
lede: El DNS es la agenda telefónica de internet: traduce los nombres que recuerdas, como veritasvpn.cloud, en las direcciones IP que tu dispositivo necesita para conectarse.
---

## Por qué los nombres necesitan traducción

Los navegadores y las apps se conectan a **direcciones IP**. Las personas recordamos nombres como `veritasvpn.cloud`. El sistema de nombres de dominio (DNS, por sus siglas en inglés) une ambas cosas.

Cuando visitas un sitio, tu dispositivo le pregunta a un **resolutor**: «¿Qué dirección tiene este nombre?». El resolutor devuelve los registros A o AAAA (y otros). Solo entonces empieza la sesión TCP/TLS.

## Quién opera los resolutores

- Tu **router o proveedor de internet** suele entregar un resolutor predeterminado por DHCP.
- Los **resolutores públicos** (Cloudflare, Google, Quad9 y otros) están disponibles en internet abierto.
- El **DNS-over-HTTPS de una app** puede saltarse por completo el resolutor del sistema.

Quien responde la consulta normalmente se entera de **qué nombres de dominio resuelves**, aunque la sesión HTTPS posterior vaya cifrada. Por eso la privacidad del DNS importa tanto como el «HTTPS en todas partes».

## Resolución recursiva (versión simplificada)

1. El resolutor local de tu dispositivo pregunta a un resolutor recursivo.
2. El resolutor recursivo recorre la jerarquía (raíz → dominio de nivel superior → servidor autoritativo) si hace falta, o responde desde su caché.
3. La respuesta vuelve a tu dispositivo y queda guardada en caché durante un tiempo (TTL).

Casi nunca hablas tú con los servidores raíz; ese trabajo lo hace el resolutor recursivo.

## DNS cifrado

- **DNS-over-TLS (DoT)**: DNS en el puerto 853 con TLS.
- **DNS-over-HTTPS (DoH)**: DNS dentro de HTTPS, normalmente en el puerto 443.

El cifrado oculta las consultas a la red local por la que pasan, pero el **resolutor elegido** sigue viéndolas. Mover las consultas al resolutor de una VPN cambia quién es esa parte.

## En la práctica

Proteger la navegación sin proteger el DNS deja un mapa en texto claro de tus destinos para quien opera tu resolutor. Usa un camino confiable, como el [DNS protegido por Veritas Shield dentro de VeritasVPN](/es/learn/que-es-veritas-shield), y compruébalo con la [prueba de fugas DNS](/es/check/dns). Si quieres entender qué pasa cuando esas consultas se escapan del túnel, lee [qué es una fuga DNS](/es/learn/que-es-una-fuga-dns).
