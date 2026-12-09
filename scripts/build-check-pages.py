#!/usr/bin/env python3
"""Generate the check pages this milestone owns, in English and Spanish.

Usage:
  python3 scripts/build-check-pages.py
  python3 scripts/build-check-pages.py --check

Writes website/check/{index,vpn,dns,report,wifi}.html and the /es/check/ mirrors.
Other check pages stay hand-written.
"""

from __future__ import annotations

import html
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEBSITE = ROOT / "website"
sys.path.insert(0, str(ROOT / "scripts"))

from site_nav import ICON_LINKS, SITE, footer_html, hreflang_html, nav_html  # noqa: E402


def esc(value: str) -> str:
    return html.escape(value, quote=True)


def json_ld(graph: list) -> str:
    payload = json.dumps(
        {"@context": "https://schema.org", "@graph": graph},
        ensure_ascii=False,
        indent=2,
    ).replace("<", "\\u003c")
    return f'  <script type="application/ld+json">\n{payload}\n  </script>'


def crumbs(lang: str, page_name: str, page_url: str, hub_url: str) -> dict:
    home = "Home" if lang == "en" else "Inicio"
    hub = "Check" if lang == "en" else "Comprobar"
    return {
        "@type": "BreadcrumbList",
        "itemListElement": [
            {"@type": "ListItem", "position": 1, "name": home, "item": f"{SITE}/"},
            {"@type": "ListItem", "position": 2, "name": hub, "item": hub_url},
            {"@type": "ListItem", "position": 3, "name": page_name, "item": page_url},
        ],
    }


def app_node(name: str, description: str, url: str, lang: str) -> dict:
    return {
        "@type": "WebApplication",
        "name": name,
        "description": description,
        "url": url,
        "applicationCategory": "SecurityApplication",
        "operatingSystem": "Web",
        "browserRequirements": "Requires JavaScript",
        "isAccessibleForFree": True,
        "inLanguage": lang,
        "provider": {"@type": "Organization", "name": "VeritasVPN", "url": f"{SITE}/"},
    }


def faq_node(items: list[tuple[str, str]]) -> dict:
    return {
        "@type": "FAQPage",
        "mainEntity": [
            {
                "@type": "Question",
                "name": question,
                "acceptedAnswer": {"@type": "Answer", "text": answer},
            }
            for question, answer in items
        ],
    }


def faq_html(heading: str, items: list[tuple[str, str]]) -> str:
    rows = []
    for question, answer in items:
        rows.append(
            "        <div class=\"check-faq-item\">\n"
            f"          <h3>{esc(question)}</h3>\n"
            f"          <p>{esc(answer)}</p>\n"
            "        </div>"
        )
    body = "\n".join(rows)
    return (
        "      <section class=\"check-faq\" id=\"faq\" aria-labelledby=\"check-faq-title\">\n"
        f"        <h2 id=\"check-faq-title\">{esc(heading)}</h2>\n"
        f"{body}\n"
        "      </section>"
    )


def link_list(heading: str, links: list[tuple[str, str]]) -> str:
    items = "\n".join(
        f'          <li><a href="{esc(href)}">{esc(label)}</a></li>' for href, label in links
    )
    return (
        "      <section class=\"check-links\" aria-labelledby=\"check-links-title\">\n"
        f"        <h2 id=\"check-links-title\">{esc(heading)}</h2>\n"
        "        <ul>\n"
        f"{items}\n"
        "        </ul>\n"
        "      </section>"
    )


def button_row(links: list[tuple[str, str, str]]) -> str:
    parts = []
    for href, label, kind in links:
        cls = "btn btn-primary" if kind == "primary" else "btn btn-outline"
        parts.append(f'          <a class="{cls}" href="{esc(href)}">{esc(label)}</a>')
    return "\n".join(parts)


def page(
    *,
    lang: str,
    rel: str,
    title: str,
    description: str,
    canonical: str,
    en_url: str,
    es_url: str,
    main: str,
    graph: list,
    extra_head: str = "",
    scripts: str = "",
) -> str:
    graph_html = json_ld(graph)
    head_extra = f"\n{extra_head}" if extra_head else ""
    script_block = f"\n{scripts}" if scripts else ""
    icons = "\n  ".join(line.strip() for line in ICON_LINKS.splitlines() if line.strip())
    return f"""<!DOCTYPE html>
<html lang="{lang}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{esc(title)}</title>
  <meta name="description" content="{esc(description)}">
  <link rel="canonical" href="{esc(canonical)}">
{hreflang_html(en_url, es_url)}
  <link rel="stylesheet" href="/css/style-typography1.css">
  <link rel="stylesheet" href="/css/check.css">
  {icons}
{graph_html}{head_extra}
</head>
<body>
  <a class="skip-link" href="#main">{'Skip to content' if lang == 'en' else 'Saltar al contenido'}</a>
{nav_html('check', rel)}
{main}
{footer_html(lang)}{script_block}
  <script type="module" src="/js/site-nav.js?v=mobilefix1"></script>
</body>
</html>
"""


def hero(kicker: str, h1: str, lede: str, other_href: str, other_label: str, other_lang: str) -> str:
    return f"""      <header class="check-hero">
        <span class="section-kicker">{esc(kicker)}</span>
        <h1>{esc(h1)}</h1>
        <p>{esc(lede)}</p>
        <p class="check-lang"><a href="{esc(other_href)}" hreflang="{other_lang}" lang="{other_lang}">{esc(other_label)}</a></p>
      </header>"""


def explain(label: str, left_h: str, left_p: str, right_h: str, right_p: str) -> str:
    return f"""      <aside class="check-explain" aria-label="{esc(label)}">
        <div>
          <h3>{esc(left_h)}</h3>
          <p>{esc(left_p)}</p>
        </div>
        <div>
          <h3>{esc(right_h)}</h3>
          <p>{esc(right_p)}</p>
        </div>
      </aside>"""


def panel(h2: str, note: str, button: str, ready: str, extra: str = "") -> str:
    extra_html = f"\n{extra}" if extra else ""
    return f"""      <section class="check-panel">
        <h2>{esc(h2)}</h2>
        <p class="check-note">{esc(note)}</p>
        <div class="check-actions">
          <button type="button" class="btn btn-primary" id="runCheck">{esc(button)}</button>
        </div>
        <div class="check-status" id="status" data-state="">{esc(ready)}</div>
        <ul class="check-result-list" id="results"></ul>
        <div class="check-outcome" id="outcome" hidden></div>{extra_html}
      </section>"""


def cta(h2: str, paragraph: str, links: list[tuple[str, str, str]]) -> str:
    return f"""      <aside class="check-cta">
        <h2>{esc(h2)}</h2>
        <p>{esc(paragraph)}</p>
        <div class="cta-row">
{button_row(links)}
        </div>
      </aside>"""


def tool_main(
    *,
    lang: str,
    other_href: str,
    back_href: str,
    kicker: str,
    h1: str,
    lede: str,
    explain_label: str,
    left_h: str,
    left_p: str,
    right_h: str,
    right_p: str,
    panel_h: str,
    note: str,
    button: str,
    ready: str,
    faqs: list[tuple[str, str]],
    faq_heading: str,
    learn_heading: str,
    learn_links: list[tuple[str, str]],
    cta_h: str,
    cta_p: str,
    cta_links: list[tuple[str, str, str]],
    panel_extra: str = "",
    between: str = "",
) -> str:
    back = "← All checks" if lang == "en" else "← Todas las comprobaciones"
    other_label = "Leer en español" if lang == "en" else "Read in English"
    other_lang = "es" if lang == "en" else "en"
    between_html = f"\n{between}" if between else ""
    return f"""  <main id="main" class="check-page">
    <div class="container">
      <a class="check-back" href="{esc(back_href)}">{esc(back)}</a>
{hero(kicker, h1, lede, other_href, other_label, other_lang)}
{explain(explain_label, left_h, left_p, right_h, right_p)}
{panel(panel_h, note, button, ready, panel_extra)}{between_html}
{faq_html(faq_heading, faqs)}
{link_list(learn_heading, learn_links)}
{cta(cta_h, cta_p, cta_links)}
    </div>
  </main>"""


def static_section(heading_id: str, heading: str, items: list[str]) -> str:
    lis = "\n".join(f"          <li>{esc(item)}</li>" for item in items)
    return (
        "      <section class=\"check-static\" aria-labelledby=\"" + esc(heading_id) + "\">\n"
        f"        <h2 id=\"{esc(heading_id)}\">{esc(heading)}</h2>\n"
        "        <ul>\n"
        f"{lis}\n"
        "        </ul>\n"
        "      </section>"
    )


def hub_main(lang: str, other_href: str, kicker: str, h1: str, lede: str, cards: list[tuple[str, str, str]], cta_h: str, cta_p: str, cta_links: list[tuple[str, str, str]]) -> str:
    other_label = "Leer en español" if lang == "en" else "Read in English"
    other_lang = "es" if lang == "en" else "en"
    card_html = []
    for href, title, text in cards:
        card_html.append(
            f"""        <a class="check-card" href="{esc(href)}">
          <strong>{esc(title)}</strong>
          <span>{esc(text)}</span>
        </a>"""
        )
    cards_joined = "\n".join(card_html)
    return f"""  <main id="main" class="check-page">
    <div class="container">
{hero(kicker, h1, lede, other_href, other_label, other_lang)}
      <div class="check-grid">
{cards_joined}
      </div>
{cta(cta_h, cta_p, cta_links)}
    </div>
  </main>"""


def pair_paths(slug: str) -> tuple[str, str]:
    if slug == "index":
        return "/check/", "/es/check/"
    return f"/check/{slug}", f"/es/check/{slug}"


def pair_urls(slug: str) -> tuple[str, str]:
    en_path, es_path = pair_paths(slug)
    return f"{SITE}{en_path}", f"{SITE}{es_path}"


def render_pages() -> dict[str, str]:
    out: dict[str, str] = {}
    copy = all_copy()
    for slug, spec in copy.items():
        for lang in ("en", "es"):
            block = spec[lang]
            en_path, es_path = pair_paths(slug)
            en_url, es_url = f"{SITE}{en_path}", f"{SITE}{es_path}"
            canonical = en_url if lang == "en" else es_url
            other_path = es_path if lang == "en" else en_path
            rel = f"check/{'index' if slug == 'index' else slug}.html"
            if lang == "es":
                rel = f"es/{rel}"
            hub = en_url if slug == "index" else (f"{SITE}/check/" if lang == "en" else f"{SITE}/es/check/")
            if slug == "index":
                graph = [crumbs(lang, block["crumb"], canonical, canonical)]
                # Hub breadcrumb is Home / Check, not three levels.
                graph = [{
                    "@type": "BreadcrumbList",
                    "itemListElement": [
                        {"@type": "ListItem", "position": 1, "name": "Home" if lang == "en" else "Inicio", "item": f"{SITE}/"},
                        {"@type": "ListItem", "position": 2, "name": block["crumb"], "item": canonical},
                    ],
                }]
                main = hub_main(
                    lang,
                    other_path,
                    block["kicker"],
                    block["h1"],
                    block["lede"],
                    block["cards"],
                    block["cta_h"],
                    block["cta_p"],
                    block["cta_links"],
                )
                scripts = ""
                extra_head = ""
            else:
                graph = [
                    app_node(block["title"], block["description"], canonical, lang),
                    crumbs(lang, block["crumb"], canonical, hub),
                ]
                if block.get("faqs"):
                    graph.append(faq_node(block["faqs"]))
                main = tool_main(
                    lang=lang,
                    other_href=other_path,
                    back_href=hub,
                    kicker=block["kicker"],
                    h1=block["h1"],
                    lede=block["lede"],
                    explain_label=block["explain_label"],
                    left_h=block["left_h"],
                    left_p=block["left_p"],
                    right_h=block["right_h"],
                    right_p=block["right_p"],
                    panel_h=block["panel_h"],
                    note=block["note"],
                    button=block["button"],
                    ready=block["ready"],
                    faqs=block["faqs"],
                    faq_heading=block["faq_heading"],
                    learn_heading=block["learn_heading"],
                    learn_links=block["learn_links"],
                    cta_h=block["cta_h"],
                    cta_p=block["cta_p"],
                    cta_links=block["cta_links"],
                    panel_extra=block.get("panel_extra", ""),
                    between=block.get("between", ""),
                )
                scripts = block.get("scripts", f'  <script type="module" src="/js/check-{slug}.js"></script>')
                extra_head = block.get("extra_head", "")
            out[rel] = page(
                lang=lang,
                rel=rel,
                title=block["title"],
                description=block["description"],
                canonical=canonical,
                en_url=en_url,
                es_url=es_url,
                main=main,
                graph=graph,
                extra_head=extra_head,
                scripts=scripts,
            )
    return out


def all_copy() -> dict:
    en_vpn_faqs = [
        (
            "Does a matching address mean I am fully protected?",
            "No. A match means this browser's public address is a published VeritasVPN exit. Other apps, IPv6, or WebRTC can still take another path. It is not a full guarantee.",
        ),
        (
            "What does not detected mean?",
            "The address is not one of the published exits. A split tunnel, a browser-only setup, or another network path can cause that. The page only says VeritasVPN was not detected.",
        ),
        (
            "Why does it sometimes say it can't tell?",
            "The exit check failed, or the published result is older than 15 minutes. Retry in a moment.",
        ),
        (
            "What is an mDNS (.local) candidate?",
            "The browser replaced a local address with a .local name. That hides the local address. It is not a public IP.",
        ),
        (
            "What is a server-reflexive address?",
            "A STUN server learned a public address for this browser. That address can identify the path even when the page's HTTPS address looks like a VPN exit.",
        ),
    ]
    es_vpn_faqs = [
        (
            "¿Una dirección que coincide significa que estoy protegido del todo?",
            "No. Una coincidencia significa que la dirección pública de este navegador es una salida publicada de VeritasVPN. Otras apps, IPv6 o WebRTC todavía pueden ir por otro camino. No es una garantía completa.",
        ),
        (
            "¿Qué significa no detectado?",
            "La dirección no es una de las salidas publicadas. Un túnel dividido, un ajuste solo del navegador u otra ruta de red pueden causar eso. La página solo dice que no detectó VeritasVPN.",
        ),
        (
            "¿Por qué a veces dice que ahora no se puede saber?",
            "Falló la comprobación de la salida, o el resultado publicado tiene más de 15 minutos. Vuelve a intentar en un momento.",
        ),
        (
            "¿Qué es un candidato mDNS (.local)?",
            "El navegador cambió una dirección local por un nombre .local. Eso oculta la dirección local. No es una IP pública.",
        ),
        (
            "¿Qué es una dirección refleja del servidor?",
            "Un servidor STUN vio una dirección pública de este navegador. Esa dirección puede identificar la ruta aunque la dirección HTTPS de la página parezca una salida de VPN.",
        ),
    ]
    en_dns_faqs = [
        (
            "What is a DNS leak?",
            "A resolver learns the hostnames you look up. If that resolver is not the one you expected, the lookup left the path you meant to use.",
        ),
        (
            "Does HTTPS hide those lookups?",
            "HTTPS hides page contents. It does not hide the name the resolver was asked for, unless the lookup itself is encrypted.",
        ),
        (
            "Why would the test find nothing?",
            "An ad blocker or a blocked probe often stops the result. Then the page can't tell. Retry.",
        ),
        (
            "If I see Cloudflare or Google, am I on Veritas Shield?",
            "Shield forwards unblocked lookups to Cloudflare and Google, and a device can use those resolvers on its own. That pair is consistent with Shield only when the address also matches a VeritasVPN exit. It is not proof by itself.",
        ),
    ]
    es_dns_faqs = [
        (
            "¿Qué es una filtración de DNS?",
            "Un resolutor se entera de los nombres que buscas. Si no es el resolutor que esperabas, la consulta salió del camino que querías usar.",
        ),
        (
            "¿HTTPS oculta esas consultas?",
            "HTTPS oculta el contenido de la página. No oculta el nombre que se le pidió al resolutor, salvo que la consulta misma vaya cifrada.",
        ),
        (
            "¿Por qué la prueba puede no encontrar nada?",
            "Un bloqueador de anuncios o una prueba bloqueada suelen impedir el resultado. Entonces la página no puede saber. Vuelve a intentar.",
        ),
        (
            "Si veo Cloudflare o Google, ¿estoy en Veritas Shield?",
            "Shield reenvía las consultas no bloqueadas a Cloudflare y a Google, y un dispositivo también puede usar esos resolutores por su cuenta. Ese par es consistente con Shield solo cuando la dirección también coincide con una salida de VeritasVPN. No es una prueba por sí solo.",
        ),
    ]
    en_report_faqs = [
        (
            "What does this report include?",
            "The public address, DNS resolvers, WebRTC, IPv6, and whether the address matches a published VeritasVPN exit.",
        ),
        (
            "What does not detected mean?",
            "The address is not one of the published exits. A browser-only setup or a split tunnel can look like that. It is not a label for the whole connection.",
        ),
        (
            "Is a quiet result a guarantee?",
            "No. It is a snapshot of this browser. Run it again after you connect if you want a before-and-after.",
        ),
    ]
    es_report_faqs = [
        (
            "¿Qué incluye este informe?",
            "La dirección pública, los resolutores DNS, WebRTC, IPv6, y si la dirección coincide con una salida publicada de VeritasVPN.",
        ),
        (
            "¿Qué significa no detectado?",
            "La dirección no es una de las salidas publicadas. Un ajuste solo del navegador o un túnel dividido pueden verse así. No es una etiqueta de toda la conexión.",
        ),
        (
            "¿Un resultado tranquilo es una garantía?",
            "No. Es una foto de este navegador. Vuelve a ejecutarlo después de conectar si quieres un antes y un después.",
        ),
    ]
    en_wifi_faqs = [
        (
            "Can this page see the Wi-Fi name or other devices?",
            "No. A website cannot read the network name, the router's client list, or what the router logs.",
        ),
        (
            "Can the Wi-Fi read the names of sites I open?",
            "Often the TLS server name (SNI) is still in plain text, so the network can see the site name but not the page contents. This page reports what Cloudflare recorded for this request. Encrypted Client Hello can change that, and it varies by browser.",
        ),
        (
            "Can the network read my DNS queries?",
            "If the resolver looks like an ISP resolver, the lookups are likely plain DNS the network can read. A public resolver may be encrypted, depending on the device. The page says likely, not certain.",
        ),
        (
            "What does a VPN change?",
            "A VPN moves a lot of what the Wi-Fi could see over to the VPN operator. It does not make you anonymous. Read how logging works and the privacy policy.",
        ),
        (
            "What should I compare?",
            "Connect to VeritasVPN and run this again. The useful comparison is whether the address, the resolvers, and the site-name line change. One run is a snapshot.",
        ),
    ]
    es_wifi_faqs = [
        (
            "¿Esta página puede ver el nombre del Wi-Fi o los otros dispositivos?",
            "No. Un sitio web no puede leer el nombre de la red, la lista de clientes del router ni lo que el router guarda en sus registros.",
        ),
        (
            "¿El Wi-Fi puede leer los nombres de los sitios que abro?",
            "A menudo el nombre del servidor TLS (SNI) sigue en texto plano, así que la red puede ver el nombre del sitio, no el contenido de la página. Esta página informa lo que Cloudflare registró para esta solicitud. Encrypted Client Hello puede cambiar eso, y depende del navegador.",
        ),
        (
            "¿La red puede leer mis consultas DNS?",
            "Si el resolutor parece del ISP, es probable que las consultas vayan en DNS simple y que la red pueda leerlas. Un resolutor público puede estar cifrado, según el dispositivo. La página dice probable, no seguro.",
        ),
        (
            "¿Qué cambia una VPN?",
            "Una VPN mueve buena parte de lo que el Wi-Fi podía ver hacia quien opera la VPN. No te vuelve anónimo. Lee cómo funciona el registro y la política de privacidad.",
        ),
        (
            "¿Qué conviene comparar?",
            "Conéctate a VeritasVPN y vuelve a ejecutar esto. Lo útil es ver si cambian la dirección, los resolutores y la línea del nombre del sitio. Una sola pasada es una foto.",
        ),
    ]

    en_wifi_between = "\n".join([
        static_section(
            "wifi-cannot",
            "What this page cannot know",
            [
                "The Wi-Fi name. A site does not receive it.",
                "Other devices on the network, or what the router has logged.",
                "A full list of every app. This is one browser, on one connection.",
            ],
        ),
        static_section(
            "wifi-measure",
            "What there is nothing to measure",
            [
                "Destination IP addresses of your other connections. This page cannot see them. On a network without a VPN, the operator usually can.",
                "Timing and data volume. The network can observe both. This page does not estimate them.",
            ],
        ),
    ])
    es_wifi_between = "\n".join([
        static_section(
            "wifi-cannot",
            "Lo que esta página no puede saber",
            [
                "El nombre del Wi-Fi. Un sitio no lo recibe.",
                "Los otros dispositivos de la red, ni lo que el router anotó.",
                "La lista completa de cada app. Esto es un navegador, en una conexión.",
            ],
        ),
        static_section(
            "wifi-measure",
            "Lo que no hay nada que medir",
            [
                "Las direcciones IP de destino de tus otras conexiones. Esta página no las ve. En una red sin VPN, quien opera la red normalmente sí.",
                "Los tiempos y el volumen de datos. La red puede observar ambos. Esta página no los estima.",
            ],
        ),
    ])

    report_map_en = """        <div class="check-map-wrap">
          <p class="check-map-label">Approximate IP location</p>
          <div id="ipMap" class="check-map" hidden aria-label="Approximate IP location map"></div>
          <p id="ipMapUnavailable" class="check-map-unavailable" role="status"></p>
        </div>"""
    report_map_es = """        <div class="check-map-wrap">
          <p class="check-map-label">Ubicación aproximada de la IP</p>
          <div id="ipMap" class="check-map" hidden aria-label="Mapa de ubicación aproximada de la IP"></div>
          <p id="ipMapUnavailable" class="check-map-unavailable" role="status"></p>
        </div>"""
    report_head = '  <link rel="stylesheet" href="/assets/leaflet/leaflet.css">'
    report_scripts = """  <script src="/assets/leaflet/leaflet.js" defer></script>
  <script type="module" src="/js/check-report.js"></script>"""

    ready_en = "Ready"
    ready_es = "Listo"
    faq_en = "Questions"
    faq_es = "Preguntas"
    learn_en = "Read more"
    learn_es = "Sigue leyendo"
    about_en = "About this check"
    about_es = "Sobre esta comprobación"
    what_en = "What this checks"
    what_es = "Qué comprueba"
    why_en = "Why it matters"
    why_es = "Por qué importa"

    return {
        "index": {
            "en": {
                "title": "Privacy Check — VeritasVPN",
                "description": "Free privacy checks from VeritasVPN: IP, DNS leak, VPN exit, Wi-Fi visibility, browser signals, and breach check. Snapshots, not a full guarantee.",
                "crumb": "Privacy check",
                "kicker": "Free privacy check",
                "h1": "What does this connection show?",
                "lede": "Each check is a snapshot of this browser on this network. One compares your address with the published VeritasVPN exits. Another describes what a Wi-Fi or ISP path can see. None of them is a full guarantee.",
                "cards": [
                    ("/check/ip", "Am I leaking my IP?", "See the public address sites can use to place this connection."),
                    ("/check/dns", "DNS leak test", "Find which resolvers learn the hostnames you look up, even when pages are HTTPS."),
                    ("/check/vpn", "VPN leak test", "Compare this address with the VeritasVPN exits, and check WebRTC and IPv6."),
                    ("/check/wifi", "What does this Wi-Fi know?", "Who on this network can see the address, the site name, and DNS lookups — and what they cannot see."),
                    ("/check/browser", "What does my browser reveal?", "See the local signals websites can read without asking — separate from your IP or VPN."),
                    ("/check/breach", "Is my email in a breach?", "Check public breach corpora so you know if an address was exposed before."),
                    ("/check/report", "Full connection report", "Run the core network checks together, including whether VeritasVPN was detected."),
                    ("/check/phishing", "Phishing link check", "Check a pasted link for common scam signals without opening the page."),
                    ("/learn/", "Privacy concepts explained", "VeritasVPN Learn: VPN, DNS, leaks, and Wi-Fi, in plain language."),
                ],
                "cta_h": "Connect, then run a check again",
                "cta_p": "VeritasVPN routes Android and Linux traffic through WireGuard in Paraguay, with Veritas Shield DNS security while connected. The useful part of these pages is the before-and-after, not a single scary number.",
                "cta_links": [
                    ("/downloads", "Download VeritasVPN", "primary"),
                    ("/#dns", "Veritas Shield", "outline"),
                    ("/#pricing", "Premium", "outline"),
                ],
            },
            "es": {
                "title": "Comprobación de privacidad — VeritasVPN",
                "description": "Comprobaciones gratis de VeritasVPN: IP, filtración DNS, salida VPN, visibilidad del Wi-Fi, señales del navegador y filtraciones de correos. Son fotos, no una garantía completa.",
                "crumb": "Comprobación de privacidad",
                "kicker": "Comprobación gratis",
                "h1": "¿Qué muestra esta conexión?",
                "lede": "Cada comprobación es una foto de este navegador en esta red. Una compara tu dirección con las salidas publicadas de VeritasVPN. Otra describe lo que puede ver un Wi-Fi o un ISP. Ninguna es una garantía completa.",
                "cards": [
                    ("/check/ip", "¿Se ve mi IP? (en inglés)", "La dirección pública que los sitios pueden usar para ubicar esta conexión."),
                    ("/es/check/dns", "Prueba de filtración DNS", "Qué resolutores se enteran de los nombres que buscas, aunque las páginas vayan por HTTPS."),
                    ("/es/check/vpn", "Prueba de filtración VPN", "Compara esta dirección con las salidas de VeritasVPN, y revisa WebRTC e IPv6."),
                    ("/es/check/wifi", "¿Qué puede ver este Wi-Fi?", "Quién en esta red puede ver la dirección, el nombre del sitio y las consultas DNS, y qué no puede ver."),
                    ("/check/browser", "¿Qué revela mi navegador? (en inglés)", "Señales locales que los sitios leen sin pedir permiso, aparte de tu IP o de la VPN."),
                    ("/check/breach", "¿Mi correo está en una filtración? (en inglés)", "Revisa corpus públicos para saber si una dirección ya se expuso."),
                    ("/es/check/report", "Informe de la conexión", "Las comprobaciones de red juntas, incluida si se detectó VeritasVPN."),
                    ("/check/phishing", "Revisión de enlaces de phishing (en inglés)", "Revisa un enlace pegado por señales comunes de estafa, sin abrir la página."),
                    ("/learn/", "Conceptos, en las guías (en inglés)", "VeritasVPN Learn: VPN, DNS, filtraciones y Wi-Fi, en lenguaje claro."),
                ],
                "cta_h": "Conéctate y vuelve a ejecutar una comprobación",
                "cta_p": "VeritasVPN lleva el tráfico de Android y Linux por WireGuard en Paraguay, con la seguridad DNS de Veritas Shield mientras estás conectado. Lo útil de estas páginas es el antes y el después, no un número alarmista.",
                "cta_links": [
                    ("/downloads", "Descargar VeritasVPN", "primary"),
                    ("/#dns", "Veritas Shield", "outline"),
                    ("/#pricing", "Premium", "outline"),
                ],
            },
        },
        "vpn": {
            "en": {
                "title": "VPN Leak Test: IP, WebRTC and IPv6 | VeritasVPN",
                "description": "Free VPN leak test. Compare this browser's address with the published VeritasVPN exits, and check WebRTC (including mDNS and server-reflexive) and IPv6.",
                "crumb": "VPN leak test",
                "kicker": "VPN leak test",
                "h1": "Is this session leaving through VeritasVPN?",
                "lede": "A VPN only helps if traffic actually stays on the tunnel. This check compares your public address with the published exits, then looks for WebRTC and IPv6 paths that can still identify you.",
                "explain_label": about_en,
                "left_h": what_en,
                "left_p": "Your public HTTPS address against the exit list VeritasVPN publishes, WebRTC candidates (mDNS names and server-reflexive addresses included), and whether a separate lookup shows an IPv6 path.",
                "right_h": why_en,
                "right_p": "A match means this browser is using a published exit. It is not a full guarantee. A different address is reported as not detected. If the exit check is stale or failed, the page says it can't tell right now.",
                "panel_h": "Leak scorecard",
                "note": "The comparison runs in this browser. It does not read the app's connected switch. A split tunnel or a browser-only setup can differ.",
                "button": "Run VPN leak test",
                "ready": ready_en,
                "faqs": en_vpn_faqs,
                "faq_heading": faq_en,
                "learn_heading": learn_en,
                "learn_links": [
                    ("/learn/what-is-webrtc-leak", "What is a WebRTC leak?"),
                    ("/learn/what-is-dns-leak", "What is a DNS leak?"),
                    ("/check/dns", "DNS leak test"),
                    ("/check/wifi", "What does this Wi-Fi know?"),
                ],
                "cta_h": "Want the tunnel on the whole device?",
                "cta_p": "VeritasVPN for Linux uses a firewall kill switch while connected. Android Connect requires Always-on VPN and Block connections without VPN. Connect, then run this again to compare.",
                "cta_links": [
                    ("/downloads", "Download", "primary"),
                    ("/check/dns", "DNS leak test", "outline"),
                ],
            },
            "es": {
                "title": "Prueba de filtración VPN: IP, WebRTC e IPv6 | VeritasVPN",
                "description": "Prueba gratis de filtración VPN. Compara la dirección de este navegador con las salidas publicadas de VeritasVPN, y revisa WebRTC (mDNS y direcciones reflejas) e IPv6.",
                "crumb": "Prueba de filtración VPN",
                "kicker": "Prueba de filtración VPN",
                "h1": "¿Esta sesión sale por VeritasVPN?",
                "lede": "Una VPN solo ayuda si el tráfico de verdad se queda en el túnel. Esta comprobación compara tu dirección pública con las salidas publicadas y después busca rutas WebRTC e IPv6 que todavía puedan identificarte.",
                "explain_label": about_es,
                "left_h": what_es,
                "left_p": "Tu dirección HTTPS pública contra la lista de salidas que publica VeritasVPN, los candidatos WebRTC (nombres mDNS y direcciones reflejas del servidor) y si otra consulta muestra una ruta IPv6.",
                "right_h": why_es,
                "right_p": "Una coincidencia significa que este navegador usa una salida publicada. No es una garantía completa. Una dirección distinta se informa como no detectado. Si la comprobación de la salida está vieja o falló, la página dice que ahora no se puede saber.",
                "panel_h": "Resultado",
                "note": "La comparación corre en este navegador. No lee el interruptor de conectado de la app. Un túnel dividido o un ajuste solo del navegador pueden verse distintos.",
                "button": "Ejecutar la prueba",
                "ready": ready_es,
                "faqs": es_vpn_faqs,
                "faq_heading": faq_es,
                "learn_heading": learn_es,
                "learn_links": [
                    ("/learn/what-is-webrtc-leak", "¿Qué es una filtración de WebRTC? (en inglés)"),
                    ("/learn/what-is-dns-leak", "¿Qué es una filtración de DNS? (en inglés)"),
                    ("/es/check/dns", "Prueba de filtración DNS"),
                    ("/es/check/wifi", "¿Qué puede ver este Wi-Fi?"),
                ],
                "cta_h": "¿Quieres el túnel en todo el dispositivo?",
                "cta_p": "VeritasVPN en Linux usa un kill switch de cortafuegos mientras está conectado. En Android, Conectar exige VPN siempre activa y Bloquear conexiones sin VPN. Conéctate y vuelve a ejecutar esto para comparar.",
                "cta_links": [
                    ("/downloads", "Descargar", "primary"),
                    ("/es/check/dns", "Prueba de filtración DNS", "outline"),
                ],
            },
        },
        "dns": {
            "en": {
                "title": "DNS Leak Test: Which Resolvers See Your Lookups | VeritasVPN",
                "description": "Free DNS leak test from VeritasVPN. See which DNS resolvers handle lookups for this browser session.",
                "crumb": "DNS leak test",
                "kicker": "DNS leak test",
                "h1": "Which DNS resolvers see your lookups?",
                "lede": "Before a page loads, your device asks a DNS resolver for the site's address. Whoever answers that query can learn which hostnames you visit.",
                "explain_label": about_en,
                "left_h": what_en,
                "left_p": "Which recursive DNS resolvers handle lookups for this browser session, using short-lived probe hostnames. Veritas does not store your query names.",
                "right_h": why_en,
                "right_p": "HTTPS hides page content, not the names you resolve. ISP or third-party DNS can still build a browsing map. On VeritasVPN, Veritas Shield keeps resolution on the in-tunnel path instead.",
                "panel_h": "DNS resolvers",
                "note": "Probe provider: edns.ip-api.com. See the Privacy Policy for details. This page still uses that probe.",
                "button": "Run DNS leak test",
                "ready": ready_en,
                "faqs": en_dns_faqs,
                "faq_heading": faq_en,
                "learn_heading": learn_en,
                "learn_links": [
                    ("/learn/what-is-dns-leak", "What is a DNS leak?"),
                    ("/learn/what-is-dns", "What is DNS?"),
                    ("/learn/what-is-protected-dns", "What is protected DNS?"),
                    ("/check/vpn", "VPN leak test"),
                ],
                "cta_h": "Your ISP can see plain DNS. Shield does not leave that path open the same way.",
                "cta_p": "While connected, Android and Linux peers resolve through the in-tunnel gateway over DNS-over-HTTPS. Veritas Shield can NXDOMAIN malware, phishing, scam, crypto, and tracker names. Trackers are their own Premium toggle and start on. Premium can also block known ad and adult domains. Well-known public DoH resolvers are blocked; uncommon or custom DoH endpoints remain a residual risk. This is DNS blocking, not page rewriting.",
                "cta_links": [
                    ("/downloads", "Download VeritasVPN", "primary"),
                    ("/#dns", "How Veritas Shield works", "outline"),
                ],
            },
            "es": {
                "title": "Prueba de filtración DNS: qué resolutores ven tus consultas | VeritasVPN",
                "description": "Prueba gratis de filtración DNS de VeritasVPN. Mira qué resolutores atienden las consultas de esta sesión del navegador.",
                "crumb": "Prueba de filtración DNS",
                "kicker": "Prueba de filtración DNS",
                "h1": "¿Qué resolutores DNS ven tus consultas?",
                "lede": "Antes de que cargue una página, tu dispositivo le pide a un resolutor DNS la dirección del sitio. Quien responde esa consulta puede saber qué nombres visitas.",
                "explain_label": about_es,
                "left_h": what_es,
                "left_p": "Qué resolutores DNS recursivos atienden las consultas de esta sesión, con nombres de prueba de vida corta. Veritas no guarda esos nombres.",
                "right_h": why_es,
                "right_p": "HTTPS oculta el contenido de la página, no los nombres que resuelves. El DNS del ISP o de un tercero igual puede armar un mapa de navegación. En VeritasVPN, Veritas Shield deja la resolución en el camino del túnel.",
                "panel_h": "Resolutores DNS",
                "note": "Proveedor de la prueba: edns.ip-api.com. Los detalles están en la política de privacidad. Esta página sigue usando esa prueba.",
                "button": "Ejecutar la prueba DNS",
                "ready": ready_es,
                "faqs": es_dns_faqs,
                "faq_heading": faq_es,
                "learn_heading": learn_es,
                "learn_links": [
                    ("/learn/what-is-dns-leak", "¿Qué es una filtración de DNS? (en inglés)"),
                    ("/learn/what-is-dns", "¿Qué es el DNS? (en inglés)"),
                    ("/learn/what-is-protected-dns", "¿Qué es el DNS protegido? (en inglés)"),
                    ("/es/check/vpn", "Prueba de filtración VPN"),
                ],
                "cta_h": "Tu ISP puede ver el DNS simple. Shield no deja ese camino abierto de la misma forma.",
                "cta_p": "Mientras estás conectado, los pares de Android y Linux resuelven por la pasarela del túnel con DNS sobre HTTPS. Veritas Shield puede responder NXDOMAIN a nombres de malware, phishing, estafas, cripto y rastreadores. Los rastreadores tienen su propio interruptor de Premium y empiezan activados. Premium también puede bloquear dominios conocidos de anuncios y de contenido adulto. Los resolutores DoH públicos conocidos están bloqueados; los endpoints DoH poco comunes o a medida siguen siendo un riesgo residual. Esto es bloqueo de DNS, no reescritura de páginas.",
                "cta_links": [
                    ("/downloads", "Descargar VeritasVPN", "primary"),
                    ("/#dns", "Cómo funciona Veritas Shield", "outline"),
                ],
            },
        },
        "report": {
            "en": {
                "title": "Connection Privacy Report — VeritasVPN",
                "description": "Run IP, DNS, WebRTC, IPv6, and the VeritasVPN exit comparison together. A plain-language snapshot, not a full guarantee.",
                "crumb": "Connection report",
                "kicker": "Full report",
                "h1": "How private is this connection?",
                "lede": "One run across the core network checks for this browser, including whether the address matches a published VeritasVPN exit.",
                "explain_label": about_en,
                "left_h": what_en,
                "left_p": "Public IP and approximate location, DNS resolvers, WebRTC and IPv6 signals, basic browser facts, and the exit comparison. Not a lab-grade audit.",
                "right_h": why_en,
                "right_p": "Seeing the address, the resolvers, and the leak paths together shows whether this session is easy to place. A match with an exit is encouraging. It is still not a full guarantee.",
                "panel_h": "Session report",
                "note": "Run it again after you connect to VeritasVPN if you want the before-and-after.",
                "button": "Run full report",
                "ready": ready_en,
                "faqs": en_report_faqs,
                "faq_heading": faq_en,
                "learn_heading": learn_en,
                "learn_links": [
                    ("/learn/what-is-dns-leak", "What is a DNS leak?"),
                    ("/learn/what-is-webrtc-leak", "What is a WebRTC leak?"),
                    ("/check/wifi", "What does this Wi-Fi know?"),
                    ("/learn/what-can-wifi-owner-see", "What a Wi-Fi owner can see"),
                ],
                "cta_h": "Turn the next run into a comparison",
                "cta_p": "Install VeritasVPN, connect, then run this report again. On Android and Linux you should see the Paraguay exit, and you can re-check DNS after Veritas Shield is active. One live exit today, shown as it is.",
                "cta_links": [
                    ("/downloads", "Download VeritasVPN", "primary"),
                    ("/#pricing", "Premium", "outline"),
                ],
                "panel_extra": report_map_en,
                "extra_head": report_head,
                "scripts": report_scripts,
            },
            "es": {
                "title": "Informe de privacidad de la conexión — VeritasVPN",
                "description": "IP, DNS, WebRTC, IPv6 y la comparación con la salida de VeritasVPN, en una sola pasada. Una foto en lenguaje claro, no una garantía completa.",
                "crumb": "Informe de la conexión",
                "kicker": "Informe completo",
                "h1": "¿Qué tan privada es esta conexión?",
                "lede": "Una pasada por las comprobaciones de red de este navegador, incluida si la dirección coincide con una salida publicada de VeritasVPN.",
                "explain_label": about_es,
                "left_h": what_es,
                "left_p": "IP pública y lugar aproximado, resolutores DNS, señales de WebRTC e IPv6, datos básicos del navegador y la comparación con la salida. No es una auditoría de laboratorio.",
                "right_h": why_es,
                "right_p": "Ver juntas la dirección, los resolutores y las rutas que se filtran muestra si esta sesión es fácil de ubicar. Coincidir con una salida es una buena señal. Sigue sin ser una garantía completa.",
                "panel_h": "Informe de la sesión",
                "note": "Vuelve a ejecutarlo después de conectarte a VeritasVPN si quieres el antes y el después.",
                "button": "Ejecutar el informe",
                "ready": ready_es,
                "faqs": es_report_faqs,
                "faq_heading": faq_es,
                "learn_heading": learn_es,
                "learn_links": [
                    ("/learn/what-is-dns-leak", "¿Qué es una filtración de DNS? (en inglés)"),
                    ("/learn/what-is-webrtc-leak", "¿Qué es una filtración de WebRTC? (en inglés)"),
                    ("/es/check/wifi", "¿Qué puede ver este Wi-Fi?"),
                    ("/es/learn/what-can-wifi-owner-see", "Qué puede ver quien controla el Wi-Fi"),
                ],
                "cta_h": "Convierte la próxima pasada en una comparación",
                "cta_p": "Instala VeritasVPN, conéctate y vuelve a ejecutar este informe. En Android y Linux deberías ver la salida de Paraguay, y puedes revisar el DNS otra vez con Veritas Shield activo. Hoy hay una sola salida, y se muestra tal como es.",
                "cta_links": [
                    ("/downloads", "Descargar VeritasVPN", "primary"),
                    ("/#pricing", "Premium", "outline"),
                ],
                "panel_extra": report_map_es,
                "extra_head": report_head,
                "scripts": report_scripts,
            },
        },
        "wifi": {
            "en": {
                "title": "What Does This Wi-Fi Know About You? | VeritasVPN",
                "description": "See what this Wi-Fi or ISP can observe about the connection: address, site name (SNI), and DNS. A snapshot of signals the site already checks. Not a full guarantee.",
                "crumb": "Wi-Fi check",
                "kicker": "Wi-Fi check",
                "h1": "What does this Wi-Fi know about you?",
                "lede": "Who can see what, on this connection. The page composes checks this site already runs. It does not see the Wi-Fi name, other devices, or the router log.",
                "explain_label": about_en,
                "left_h": what_en,
                "left_p": "The public address, ISP, and approximate place; language, timezone, screen, and platform (read only in this browser); WebRTC addresses; which DNS resolver answers; and whether this request sent the site name in plain text.",
                "right_h": why_en,
                "right_p": "The network operator and the ISP sit on the path. HTTPS hides page contents. It does not always hide the site name or plain DNS. A VPN moves much of that view to the VPN operator. It does not erase it.",
                "panel_h": "This connection",
                "note": "DNS still uses the current edns.ip-api.com probe. The site-name line is what Cloudflare reports for this request to veritasvpn.cloud. Nothing here is stored as a profile.",
                "button": "Run this check",
                "ready": ready_en,
                "faqs": en_wifi_faqs,
                "faq_heading": faq_en,
                "learn_heading": learn_en,
                "learn_links": [
                    ("/learn/what-can-wifi-owner-see", "What a Wi-Fi owner can and cannot see"),
                    ("/learn/is-public-wifi-safe", "Is public Wi-Fi safe?"),
                    ("/learn/how-to-secure-your-wifi", "How to secure your Wi-Fi"),
                    ("/learn/vpn-logging-explained", "VPN logging explained"),
                    ("/privacy", "Privacy policy"),
                ],
                "cta_h": "Connect to VeritasVPN and run this again to compare",
                "cta_p": "The comparison is the useful part: address, resolvers, and whether the site name is still in plain text. VeritasVPN has one live exit, in Paraguay. This page does not claim a site will behave differently. Read the logging guide and the privacy policy for what the VPN operator can see.",
                "cta_links": [
                    ("/downloads", "Download VeritasVPN", "primary"),
                    ("/learn/vpn-logging-explained", "VPN logging", "outline"),
                    ("/privacy", "Privacy policy", "outline"),
                ],
                "between": en_wifi_between,
            },
            "es": {
                "title": "¿Qué puede ver este Wi-Fi de ti? | VeritasVPN",
                "description": "Qué puede observar este Wi-Fi o el ISP de la conexión: dirección, nombre del sitio (SNI) y DNS. Una foto con las comprobaciones que el sitio ya hace. No es una garantía completa.",
                "crumb": "Comprobación de Wi-Fi",
                "kicker": "Comprobación de Wi-Fi",
                "h1": "¿Qué puede ver este Wi-Fi de ti?",
                "lede": "Quién puede ver qué, en esta conexión. La página junta comprobaciones que este sitio ya hace. No ve el nombre del Wi-Fi, los otros dispositivos ni el registro del router.",
                "explain_label": about_es,
                "left_h": what_es,
                "left_p": "La dirección pública, el ISP y el lugar aproximado; idioma, zona horaria, pantalla y plataforma (leídos solo en este navegador); direcciones WebRTC; qué resolutor DNS responde; y si esta solicitud envió el nombre del sitio en texto plano.",
                "right_h": why_es,
                "right_p": "Quien opera la red y el ISP están en el camino. HTTPS oculta el contenido de la página. No siempre oculta el nombre del sitio ni el DNS simple. Una VPN mueve buena parte de esa vista hacia quien opera la VPN. No la borra.",
                "panel_h": "Esta conexión",
                "note": "El DNS sigue usando la prueba actual de edns.ip-api.com. La línea del nombre del sitio es lo que Cloudflare informa para esta solicitud a veritasvpn.cloud. Nada de esto se guarda como un perfil.",
                "button": "Ejecutar la comprobación",
                "ready": ready_es,
                "faqs": es_wifi_faqs,
                "faq_heading": faq_es,
                "learn_heading": learn_es,
                "learn_links": [
                    ("/es/learn/what-can-wifi-owner-see", "Qué puede ver, y qué no, quien controla el Wi-Fi"),
                    ("/learn/is-public-wifi-safe", "¿Es seguro el Wi-Fi público? (en inglés)"),
                    ("/learn/how-to-secure-your-wifi", "Cómo asegurar tu Wi-Fi (en inglés)"),
                    ("/learn/vpn-logging-explained", "Cómo se explica el registro de una VPN (en inglés)"),
                    ("/privacy", "Política de privacidad"),
                ],
                "cta_h": "Conéctate a VeritasVPN y vuelve a ejecutar esto para comparar",
                "cta_p": "Lo útil es la comparación: la dirección, los resolutores y si el nombre del sitio sigue en texto plano. VeritasVPN tiene una salida en vivo, en Paraguay. Esta página no promete que un sitio se comporte distinto. Lee la guía de registro y la política de privacidad para saber qué puede ver quien opera la VPN.",
                "cta_links": [
                    ("/downloads", "Descargar VeritasVPN", "primary"),
                    ("/learn/vpn-logging-explained", "Registro de la VPN", "outline"),
                    ("/privacy", "Política de privacidad", "outline"),
                ],
                "between": es_wifi_between,
            },
        },
    }


def main() -> int:
    check = "--check" in sys.argv
    rendered = render_pages()
    mismatches = []
    for rel, text in sorted(rendered.items()):
        path = WEBSITE / rel
        if check:
            current = path.read_text(encoding="utf-8") if path.exists() else ""
            if current != text:
                mismatches.append(rel)
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        print(f"wrote {rel}")
    if mismatches:
        print("check pages are out of date with scripts/build-check-pages.py:", file=sys.stderr)
        for rel in mismatches:
            print(f"  {rel}", file=sys.stderr)
        return 1
    if not check:
        print(f"generated {len(rendered)} check pages")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
