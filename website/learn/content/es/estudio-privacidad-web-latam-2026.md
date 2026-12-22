---
title: Mini-estudio de privacidad web en LatAm (diciembre 2026)
description: Analizamos 25 sitios web populares de América Latina: el 76% incluye rastreadores en su HTML inicial y el 48% sigue sin HSTS.
category: threats
slug: estudio-privacidad-web-latam-2026
en_slug: latam-website-privacy-study-2026
related: [what-can-wifi-owner-see, que-es-una-fuga-webrtc, que-es-veritas-shield]
updated: 2026-12-22
lede: Una medición puntual, no invasiva y reproducible de la privacidad de 25 sitios web muy conocidos de Paraguay, Argentina, México, Colombia y Chile, realizada el 21 de diciembre de 2026.
---

## Resumen

El **21 de diciembre de 2026 (20:34 UTC-3)** realizamos una medición puntual, no invasiva y reproducible sobre **25 sitios web públicos muy conocidos de América Latina**: cinco por país en **Paraguay, Argentina, México, Colombia y Chile**, equilibrados en **Medios de comunicación (10), Telecomunicaciones (5), Comercio electrónico (5) y Portales públicos/servicios (5)**.

Cada portada se consultó con **una sola petición HTTP GET** usando exactamente las mismas reglas de detección de rastreadores (lista de 68 dominios), cabeceras de seguridad y cookies del [Escáner de Rastreadores Web de VeritasVPN](/es/check/site). No se usó navegador headless ni se ejecutó JavaScript: las cifras representan un **piso mínimo conservador** de lo que realmente carga el navegador de un usuario.

Fecha y hora del análisis: **2026-12-21 20:34:24 (America/Asuncion, UTC-3)**.

## Hallazgos principales

- **100% (25/25) usan HTTPS**, pero **48% (12/25) omiten HSTS** (`Strict-Transport-Security`), **52% (13/25) omiten CSP** (`Content-Security-Policy`), **68% (17/25) omiten `X-Content-Type-Options`**, **72% (18/25) omiten `Referrer-Policy`** y **88% (22/25) omiten `Permissions-Policy`**.
- **76% (19/25) incrustan al menos un dominio de rastreo conocido directamente en el HTML inicial** (`<script>`, `<iframe>` o `<img>`). Mediana: **1 dominio rastreador** (promedio: **1,48**; máximo: **5** en La Nación AR, seguido de **4** en El Universal MX y **4** en Milenio MX).
- **Google Tag Manager domina incluso en portales estatales:** apareció en el HTML inicial del **72% (18/25)** de los sitios analizados, incluidos **4 de los 5 portales públicos** (`argentina.gob.ar`, `gob.mx`, `mintic.gov.co` y `chileatiende.gob.cl`). Como GTM carga otros scripts de forma dinámica, la cantidad real de rastreadores al abrir el sitio en un navegador suele ser todavía mayor.
- **Los medios concentran más del triple de rastreadores que el resto:** **9 de 10 portadas de noticias (90%)** incluían rastreadores conocidos, con un promedio de **2,50 dominios rastreadores** (y 7,5 dominios de terceros) por portada, frente a **0,80** en telecomunicaciones, comercio electrónico y portales públicos.
- **Solo 4 de 25 sitios (16%) envían las cuatro cabeceras clave de seguridad** (`HSTS`, `CSP`, `Referrer-Policy` y `X-Content-Type-Options`): **Superseis (PY)**, **Mercado Libre CO (CO)**, **MinTIC Colombia (CO)** y **ChileAtiende (CL)**. En el otro extremo, **7 sitios (28%) no envían ninguna de las cuatro**: ABC Color (PY), Personal Paraguay (PY), ANDE (PY), Personal Argentina (AR), Milenio (MX), Elektra (MX) y Gob.mx (MX).
- **52% de las cookies iniciales omiten el atributo `Secure`:** 15 sitios enviaron **50 cookies** en la primera respuesta HTTP sin iniciar sesión. De esas 50 cookies, **26 (52%) no tenían `Secure`**, **21 (42%) no tenían `HttpOnly`** y **20 (40%) no tenían `SameSite`**. Como contraste positivo, **Telmex (MX)** envió 11 cookies con el 100% de los tres atributos activados; en cambio, **ANDE (PY)** omitió `Secure` en 7/7 cookies y **Falabella Chile (CL)** omitió los tres atributos en 7/8 cookies.

## Principales rastreadores detectados en HTML estático

| Proveedor | Sitios (de 25) | Porcentaje |
| --- | ---: | ---: |
| Google Tag Manager | 18 | 72,0% |
| Google DoubleClick | 6 | 24,0% |
| Comscore | 5 | 20,0% |
| Meta (Facebook) | 4 | 16,0% |
| Google Ads | 1 | 4,0% |
| Taboola | 1 | 4,0% |

## Resumen por país (5 sitios por país)

| País | Sitios con rastreadores | Suma de hosts rastreadores | HSTS | CSP | Referrer-Policy | X-Content-Type-Options | Cookies iniciales (sin `Secure`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Paraguay (PY) | 4 / 5 | 6 | 2 / 5 | 1 / 5 | 1 / 5 | 1 / 5 | 11 (10) |
| Argentina (AR) | 5 / 5 | 13 | 3 / 5 | 2 / 5 | 0 / 5 | 1 / 5 | 4 (2) |
| México (MX) | 3 / 5 | 9 | 1 / 5 | 2 / 5 | 0 / 5 | 1 / 5 | 18 (6) |
| Colombia (CO) | 4 / 5 | 6 | 3 / 5 | 4 / 5 | 4 / 5 | 4 / 5 | 5 (0) |
| Chile (CL) | 3 / 5 | 3 | 4 / 5 | 3 / 5 | 2 / 5 | 1 / 5 | 12 (8) |

**Nota:** Con 5 sitios por país, esta tabla es una fotografía de portales representativos y no un censo estadístico de toda la web nacional.

## Resumen por categoría

| Categoría | Tamaño de la muestra | Sitios con rastreadores | Promedio de hosts rastreadores | Total de hosts de terceros | HSTS | CSP | Referrer-Policy | X-Content-Type-Options |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Medios | 10 | 9 / 10 (90%) | 2,50 | 75 | 3 / 10 | 5 / 10 | 2 / 10 | 1 / 10 |
| Telecomunicaciones | 5 | 4 / 5 (80%) | 0,80 | 11 | 3 / 5 | 3 / 5 | 1 / 5 | 2 / 5 |
| Comercio electrónico | 5 | 2 / 5 (40%) | 0,80 | 14 | 4 / 5 | 2 / 5 | 2 / 5 | 2 / 5 |
| Portal público | 5 | 4 / 5 (80%) | 0,80 | 8 | 3 / 5 | 2 / 5 | 2 / 5 | 3 / 5 |

## Resultados completos de los 25 sitios

| País | Categoría | Sitio | Hosts de terceros | Hosts rastreadores | Rastreadores encontrados (HTML estático) | HSTS | CSP | RP | XCTO | Cookies (sin `Secure`) |
| --- | --- | --- | ---: | ---: | --- | :---: | :---: | :---: | :---: | ---: |
| PY | Medios | ABC Color | 3 | 2 | Google DoubleClick, Google Tag Manager | No | No | No | No | 0 (0) |
| PY | Medios | Última Hora | 7 | 2 | Google Ads, Google Tag Manager | Sí | No | No | No | 0 (0) |
| PY | Telecomunicaciones | Personal Paraguay | 1 | 1 | Google Tag Manager | No | No | No | No | 2 (2) |
| PY | Comercio electrónico | Superseis | 3 | 1 | Google Tag Manager | Sí | Sí | Sí | Sí | 2 (1) |
| PY | Portal público | ANDE | 0 | 0 | — | No | No | No | No | 7 (7) |
| AR | Medios | Infobae | 7 | 3 | Comscore, Google Tag Manager, Meta | Sí | Sí | No | No | 0 (0) |
| AR | Medios | La Nación AR | 10 | 5 | Comscore (×2 hosts), Google DoubleClick, GTM, Meta | No | Sí | No | No | 1 (0) |
| AR | Telecomunicaciones | Personal Argentina | 1 | 1 | Google Tag Manager | No | No | No | No | 0 (0) |
| AR | Comercio electrónico | Frávega | 5 | 3 | Google DoubleClick (×2 hosts), Google Tag Manager | Sí | No | No | No | 3 (2) |
| AR | Portal público | Argentina.gob.ar | 1 | 1 | Google Tag Manager | Sí | No | No | Sí | 0 (0) |
| MX | Medios | El Universal | 11 | 4 | Google DoubleClick, GTM, Meta, Taboola | No | Sí | No | No | 1 (0) |
| MX | Medios | Milenio | 9 | 4 | Comscore, Google DoubleClick, GTM, Meta | No | No | No | No | 1 (1) |
| MX | Telecomunicaciones | Telmex | 0 | 0 | — | Sí | Sí | No | Sí | 11 (0) |
| MX | Comercio electrónico | Elektra | 3 | 0 | — | No | No | No | No | 3 (3) |
| MX | Portal público | Gob.mx | 2 | 1 | Google Tag Manager | No | No | No | No | 2 (2) |
| CO | Medios | El Tiempo | 12 | 3 | Comscore, Google DoubleClick, Google Tag Manager | No | No | Sí | No | 0 (0) |
| CO | Medios | El Espectador | 9 | 1 | Google Tag Manager | No | Sí | Sí | Sí | 0 (0) |
| CO | Telecomunicaciones | Claro Colombia | 5 | 1 | Google Tag Manager | Sí | Sí | No | Sí | 0 (0) |
| CO | Comercio electrónico | Mercado Libre CO | 1 | 0 | — | Sí | Sí | Sí | Sí | 5 (0) |
| CO | Portal público | MinTIC Colombia | 4 | 1 | Google Tag Manager | Sí | Sí | Sí | Sí | 0 (0) |
| CL | Medios | Emol | 3 | 0 | — | Sí | No | No | No | 1 (1) |
| CL | Medios | La Tercera | 4 | 1 | Comscore | No | Sí | No | No | 1 (0) |
| CL | Telecomunicaciones | Entel Chile | 4 | 1 | Google Tag Manager | Sí | Sí | Sí | No | 0 (0) |
| CL | Comercio electrónico | Falabella Chile | 2 | 0 | — | Sí | No | No | No | 8 (7) |
| CL | Portal público | ChileAtiende | 1 | 1 | Google Tag Manager | Sí | Sí | Sí | Sí | 2 (0) |

## Qué mide este estudio — y qué no mide

- **Solo HTML estático y cabeceras HTTP de portada:** Cada dominio recibió una sola petición GET (`User-Agent: VeritasVPN-SiteCheck/1.0`, timeout de 10 s, siguiendo redirecciones) sin ejecutar JavaScript. Los sitios que inyectan publicidad, analítica o grabación de sesiones dinámicamente (por ejemplo, vía Google Tag Manager o frameworks SPA) mostrarán **menos rastreadores aquí** que en un navegador real. Los resultados son un **mínimo comprobable**, no el techo real.
- **Sin interacción con banners de cookies:** Solo observamos lo que llega en la primera respuesta HTTP antes de aceptar o rechazar avisos de consentimiento.
- **Lista pública de 68 dominios rastreadores:** Se usan las mismas reglas de VeritasVPN para analítica, gestores de etiquetas, redes publicitarias, píxeles sociales y session replay. Redes publicitarias regionales menos conocidas o proxies en primer dominio no se cuentan como rastreadores nombrados.
- **Criterio de limpieza de la muestra:** Sitios que devolvieron bloqueos anti-bot HTTP 403, pantallas de verificación o timeouts en una petición GET simple fueron descartados antes de la corrida final para garantizar que los 25 registros correspondan a portadas HTTP 200 reales.

Puedes comprobar cualquier sitio web por tu cuenta —sin cuenta, gratis y con las mismas reglas— en **[veritasvpn.cloud/es/check/site](/es/check/site)**.
