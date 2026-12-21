---
title: Qué es Veritas Shield: seguridad DNS dentro del túnel
description: Cómo Veritas Shield bloquea malware, phishing, estafas, criptominería y rastreadores a nivel DNS dentro del túnel WireGuard sin guardar registros.
category: protect
slug: que-es-veritas-shield
en_slug: what-is-veritas-shield
related: [que-es-una-fuga-dns, es-seguro-el-wifi-publico, politica-sin-registros-vpn]
updated: 2026-12-21
lede: Veritas Shield es la capa de seguridad DNS integrada en VeritasVPN que filtra dominios maliciosos y rastreadores dentro del túnel WireGuard antes de que tu navegador establezca la conexión.
---

## Cómo funciona dentro del túnel

Mientras estás conectado en Android o Linux, tu dispositivo envía sus consultas DNS a nuestra puerta de enlace interna (`10.0.0.1`).

- Si el dominio figura en las listas activas (malware, phishing, estafas, criptominería o rastreadores —y opcionalmente anuncios o sitios para adultos en Premium—), Veritas Shield responde `NXDOMAIN` y la conexión nunca sale.
- Si está permitido, la consulta se resuelve mediante **DNS-over-HTTPS** en lugar de DNS sin cifrar hacia el Wi-Fi local.

## Controles claros y sin registros de consultas

- **Sitios maliciosos y rastreadores** vienen activados por defecto.
- **Anuncios y sitios para adultos** permanecen apagados hasta que los actives en los ajustes de la app.
- **Sin historial DNS:** no guardamos un registro de consultas DNS. Solo conservamos conteos agregados por categoría y retenemos temporalmente (unos dos minutos) un dominio bloqueado asociado a la IP interna del túnel para mostrar el aviso en la app.

## Límites honestos

Veritas Shield es filtrado DNS, no un antivirus ni un bloqueador cosmético dentro de la página. Si un anuncio o rastreador se sirve desde el mismo dominio que el contenido principal, el bloqueo DNS no puede separarlos sin romper el sitio. También puedes comprobar un enlace sospechoso antes de abrirlo con nuestro [comprobador de enlaces de phishing](/es/check/phishing) o revisar los rastreadores de una web con el [escáner de rastreadores](/es/check/site).
