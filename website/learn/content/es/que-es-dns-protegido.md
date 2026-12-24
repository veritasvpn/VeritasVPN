---
title: ¿Qué es el DNS protegido?
description: Filtrar y cifrar el DNS dentro de una VPN para que los dominios de malware y phishing fallen de forma segura mientras estás conectado.
category: protect
slug: que-es-dns-protegido
en_slug: what-is-protected-dns
related: [que-es-veritas-shield, que-es-dns, que-es-una-fuga-dns, politica-sin-registros-vpn]
updated: 2026-12-24
lede: DNS protegido significa que tu VPN resuelve los nombres a través de una puerta de enlace controlada, a menudo con listas de amenazas, para que las consultas no queden en manos del resolutor cualquiera de una cafetería.
---

## Partes de la función

1. **Obligar al DNS a pasar por el túnel**, para que el resolutor de tu proveedor no sea el camino por defecto.
2. **Cifrar la salida** (DoH/DoT) entre la puerta de enlace y los resolutores recursivos.
3. **Bloquear dominios maliciosos conocidos** (malware, phishing) con NXDOMAIN o sumideros (sinkholes).
4. **Reducir las evasiones**: descartar el DNS y el DoT sin cifrar, y los destinos DoH públicos más conocidos, que salgan de los pares.

## Lo que no es

No sustituye las actualizaciones de seguridad del navegador ni el sentido común. No ve dentro del contenido HTTPS. El DoH propio de una app hacia destinos desconocidos todavía puede saltarse algunos bloqueos.

## Cómo comprobarlo

Ejecuta la [prueba de fugas DNS](/es/check/dns) desconectado y conectado. Cuando el túnel funciona bien, los resolutores deberían cambiar al camino del proveedor al conectarte.

## VeritasVPN

En VeritasVPN esta capacidad se ofrece como **[Veritas Shield](/es/learn/que-es-veritas-shield)**: listas por categorías, controles Premium para sitios maliciosos, rastreadores, anuncios y sitios para adultos, y honestidad sobre la visibilidad del DoH hacia terceros. El filtrado usa NXDOMAIN en el DNS, no reescribe páginas. Mientras estás conectado, los pares de Android y Linux usan `10.0.0.1` como DNS. El DoH personalizado todavía puede saltarse las listas.
