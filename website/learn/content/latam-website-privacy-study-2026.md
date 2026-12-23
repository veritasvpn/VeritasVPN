---
title: LatAm Website Privacy Mini-Study (December 2026)
description: We scanned 25 major Latin American websites for static trackers, cookies, and security headers — 76% load trackers before JS even runs, and 48% still lack HSTS.
category: threats
slug: latam-website-privacy-study-2026
related: [what-can-wifi-owner-see, what-is-webrtc-leak, can-isp-see-vpn-traffic]
updated: 2026-12-22
lede: A single-request, non-destructive privacy snapshot of 25 well-known websites in Paraguay, Argentina, Mexico, Colombia, and Chile, scanned on December 21, 2026.
---

## Summary

On **December 21, 2026 (20:34 UTC-3)**, we ran a single-request, non-destructive privacy and security-header scan across **25 well-known public websites in Latin America**—five each from **Paraguay, Argentina, Mexico, Colombia, and Chile**, balanced across **News (10), Telecom (5), E-commerce (5), and Public Portals/Utilities (5)**.

Every site was fetched once with a polite GET request using the same static HTML, cookie, and 68-domain tracker-matching rules that power VeritasVPN's free [Website Tracker Scanner](/check/site). No headless browser was used and no JavaScript was executed—meaning these numbers represent a **conservative lower bound** on what a real visitor's browser loads.

Scan timestamp: **2026-12-21 20:34:24 (America/Asuncion, UTC-3)**.

## Headline Findings

- **100% (25/25) serve HTTPS**, yet **48% (12/25) omit HSTS** (`Strict-Transport-Security`), **52% (13/25) omit CSP**, **68% (17/25) omit `X-Content-Type-Options`**, **72% (18/25) omit `Referrer-Policy`**, and **88% (22/25) omit `Permissions-Policy`**.
- **76% (19/25) embed at least one known tracker host directly in first-load HTML** (`<script>`, `<iframe>`, or `<img>`). Median: **1 tracker host** (mean: **1.48**; max: **5** on La Nación AR, followed by **4** each on El Universal MX and Milenio MX).
- **Google Tag Manager is everywhere:** present in static HTML on **72% (18/25)** of all sites—including **4 of 5 government/public portals** (`argentina.gob.ar`, `gob.mx`, `mintic.gov.co`, and `chileatiende.gob.cl`). Because GTM dynamically injects additional tags at runtime, actual browser-level tracker counts are almost certainly higher.
- **News sites carry >3× the tracker load of other sectors:** **9 of 10 news homepages (90%)** embedded known trackers, averaging **2.50 tracker hosts** and **7.5 third-party hosts** per page, versus **0.80 tracker hosts** across Telecom, E-commerce, and Public Portals.
- **Only 4 of 25 sites (16%) ship all four core security headers** (`HSTS`, `CSP`, `Referrer-Policy`, `X-Content-Type-Options`): **Superseis (PY)**, **Mercado Libre CO (CO)**, **MinTIC Colombia (CO)**, and **ChileAtiende (CL)**. Meanwhile, **7 of 25 sites (28%) ship none of the four**: ABC Color (PY), Personal Paraguay (PY), ANDE (PY), Personal Argentina (AR), Milenio (MX), Elektra (MX), and Gob.mx (MX).
- **52% of first-load cookies omit `Secure`:** 15 sites set **50 cookies** on the initial unauthenticated GET response. Of those 50 cookies, **26 (52%) lacked `Secure`**, **21 (42%) lacked `HttpOnly`**, and **20 (40%) lacked `SameSite`**. Standout contrast: **Telmex (MX)** set 11 cookies with 100% `Secure`/`HttpOnly`/`SameSite`, whereas **ANDE (PY)** omitted `Secure` on 7/7 cookies and **Falabella Chile (CL)** omitted all three flags on 7/8 cookies.

## Top Trackers Detected in Static HTML

| Tracker Vendor | Sites (of 25) | Share |
| --- | ---: | ---: |
| Google Tag Manager | 18 | 72.0% |
| Google DoubleClick | 6 | 24.0% |
| Comscore | 5 | 20.0% |
| Meta (Facebook) | 4 | 16.0% |
| Google Ads | 1 | 4.0% |
| Taboola | 1 | 4.0% |

## Breakdown by Country (5 sites each)

| Country | Sites w/ Trackers | Total Tracker Hosts | HSTS | CSP | Referrer-Policy | X-Content-Type-Options | First-Load Cookies (Missing `Secure`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Paraguay (PY) | 4 / 5 | 6 | 2 / 5 | 1 / 5 | 1 / 5 | 1 / 5 | 11 (10) |
| Argentina (AR) | 5 / 5 | 13 | 3 / 5 | 2 / 5 | 0 / 5 | 1 / 5 | 4 (2) |
| Mexico (MX) | 3 / 5 | 9 | 1 / 5 | 2 / 5 | 0 / 5 | 1 / 5 | 18 (6) |
| Colombia (CO) | 4 / 5 | 6 | 3 / 5 | 4 / 5 | 4 / 5 | 4 / 5 | 5 (0) |
| Chile (CL) | 3 / 5 | 3 | 4 / 5 | 3 / 5 | 2 / 5 | 1 / 5 | 12 (8) |

**Note:** With 5 sites per country, country figures are a snapshot of major portals rather than a statistical census of each national web ecosystem.

## Breakdown by Category

| Category | Sample Size | Sites w/ Trackers | Mean Tracker Hosts | Total 3P Hosts | HSTS | CSP | Referrer-Policy | X-Content-Type-Options |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| News | 10 | 9 / 10 (90%) | 2.50 | 75 | 3 / 10 | 5 / 10 | 2 / 10 | 1 / 10 |
| Telecom | 5 | 4 / 5 (80%) | 0.80 | 11 | 3 / 5 | 3 / 5 | 1 / 5 | 2 / 5 |
| E-commerce | 5 | 2 / 5 (40%) | 0.80 | 14 | 4 / 5 | 2 / 5 | 2 / 5 | 2 / 5 |
| Public Portal | 5 | 4 / 5 (80%) | 0.80 | 8 | 3 / 5 | 2 / 5 | 2 / 5 | 3 / 5 |

## Full 25-Site Results

| Country | Category | Site | 3P Hosts | Tracker Hosts | Trackers Found (Static HTML) | HSTS | CSP | RP | XCTO | Cookies (Miss `Secure`) |
| --- | --- | --- | ---: | ---: | --- | :---: | :---: | :---: | :---: | ---: |
| PY | News | ABC Color | 3 | 2 | Google DoubleClick, Google Tag Manager | No | No | No | No | 0 (0) |
| PY | News | Última Hora | 7 | 2 | Google Ads, Google Tag Manager | Yes | No | No | No | 0 (0) |
| PY | Telecom | Personal Paraguay | 1 | 1 | Google Tag Manager | No | No | No | No | 2 (2) |
| PY | E-commerce | Superseis | 3 | 1 | Google Tag Manager | Yes | Yes | Yes | Yes | 2 (1) |
| PY | Public Portal | ANDE | 0 | 0 | — | No | No | No | No | 7 (7) |
| AR | News | Infobae | 7 | 3 | Comscore, Google Tag Manager, Meta | Yes | Yes | No | No | 0 (0) |
| AR | News | La Nación AR | 10 | 5 | Comscore (×2 hosts), Google DoubleClick, GTM, Meta | No | Yes | No | No | 1 (0) |
| AR | Telecom | Personal Argentina | 1 | 1 | Google Tag Manager | No | No | No | No | 0 (0) |
| AR | E-commerce | Frávega | 5 | 3 | Google DoubleClick (×2 hosts), Google Tag Manager | Yes | No | No | No | 3 (2) |
| AR | Public Portal | Argentina.gob.ar | 1 | 1 | Google Tag Manager | Yes | No | No | Yes | 0 (0) |
| MX | News | El Universal | 11 | 4 | Google DoubleClick, GTM, Meta, Taboola | No | Yes | No | No | 1 (0) |
| MX | News | Milenio | 9 | 4 | Comscore, Google DoubleClick, GTM, Meta | No | No | No | No | 1 (1) |
| MX | Telecom | Telmex | 0 | 0 | — | Yes | Yes | No | Yes | 11 (0) |
| MX | E-commerce | Elektra | 3 | 0 | — | No | No | No | No | 3 (3) |
| MX | Public Portal | Gob.mx | 2 | 1 | Google Tag Manager | No | No | No | No | 2 (2) |
| CO | News | El Tiempo | 12 | 3 | Comscore, Google DoubleClick, Google Tag Manager | No | No | Yes | No | 0 (0) |
| CO | News | El Espectador | 9 | 1 | Google Tag Manager | No | Yes | Yes | Yes | 0 (0) |
| CO | Telecom | Claro Colombia | 5 | 1 | Google Tag Manager | Yes | Yes | No | Yes | 0 (0) |
| CO | E-commerce | Mercado Libre CO | 1 | 0 | — | Yes | Yes | Yes | Yes | 5 (0) |
| CO | Public Portal | MinTIC Colombia | 4 | 1 | Google Tag Manager | Yes | Yes | Yes | Yes | 0 (0) |
| CL | News | Emol | 3 | 0 | — | Yes | No | No | No | 1 (1) |
| CL | News | La Tercera | 4 | 1 | Comscore | No | Yes | No | No | 1 (0) |
| CL | Telecom | Entel Chile | 4 | 1 | Google Tag Manager | Yes | Yes | Yes | No | 0 (0) |
| CL | E-commerce | Falabella Chile | 2 | 0 | — | Yes | No | No | No | 8 (7) |
| CL | Public Portal | ChileAtiende | 1 | 1 | Google Tag Manager | Yes | Yes | Yes | Yes | 2 (0) |

## What This Study Measures — and What It Does Not Measure

- **Static HTML and HTTP response headers only:** Each site was fetched once with a standard HTTP GET (`User-Agent: VeritasVPN-SiteCheck/1.0`, 10-second timeout, following redirects). No JavaScript was executed. Sites that load analytics, ad exchanges, or session-replay scripts dynamically via Google Tag Manager, Next.js/React hydration, or client-side bundles will show **0 or fewer trackers here** than in a real browser. Think of these numbers as the minimum floor of tracking.
- **No cookie-consent interaction:** We did not click "Accept" or "Reject" banners; we only observed what is embedded in the initial HTML and `Set-Cookie` response headers before user consent.
- **68-domain curated tracker registry:** Matching uses VeritasVPN's open 68-domain list covering major analytics, tag managers, ad exchanges, social pixels, and session-replay vendors. Lesser-known regional ad networks or first-party proxied analytics endpoints are counted as generic third-party hosts (or same-site) rather than named trackers.
- **Selection hygiene:** Several well-known sites that returned HTTP 403 bot blocks, verification interstitials, or timeouts on a single polite GET (e.g., Tigo PY, Liverpool MX, Éxito CO, Gob.cl, and Mercado Libre AR/MX/CL verification walls) were excluded before running the final dataset so every row reflects a genuine HTTP 200 homepage.

You can test any URL yourself—with the same static scanner, zero accounts, and no logging—at **[veritasvpn.cloud/check/site](/check/site)**.
