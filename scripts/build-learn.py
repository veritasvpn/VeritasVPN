#!/usr/bin/env python3
"""Generate VeritasVPN Learn hub + article HTML from Markdown sources.

Usage:
  python3 scripts/build-learn.py

Reads:  website/learn/content/*.md
Writes: website/learn/index.html, website/learn/<slug>.html
Updates the LEARN block inside website/sitemap.xml
"""

from __future__ import annotations

import html
import json
import re
import sys
from collections import defaultdict
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONTENT_DIR = ROOT / "website" / "learn" / "content"
OUT_DIR = ROOT / "website" / "learn"
SITEMAP = ROOT / "website" / "sitemap.xml"
SITE = "https://veritasvpn.cloud"

sys.path.insert(0, str(ROOT / "scripts"))
from site_nav import ICON_LINKS, clean_site_url, footer_html, nav_html  # noqa: E402

CATEGORIES = [
    ("basics", "Basics", "Core ideas behind private networking."),
    ("threats", "Threats & leaks", "How exposure happens on the open internet."),
    ("compare", "Compare", "How VPNs sit next to proxies, Tor, and other tools."),
    ("protect", "Protect", "Practical steps and product concepts."),
]

CATEGORY_LABEL = {k: label for k, label, _ in CATEGORIES}


def parse_frontmatter(raw: str) -> tuple[dict, str]:
    if not raw.startswith("---"):
        raise ValueError("missing frontmatter")
    end = raw.find("\n---", 3)
    if end < 0:
        raise ValueError("unterminated frontmatter")
    meta_raw = raw[3:end].strip()
    body = raw[end + 4 :].lstrip("\n")
    meta: dict = {}
    for line in meta_raw.splitlines():
        if ":" not in line:
            continue
        key, val = line.split(":", 1)
        key = key.strip()
        val = val.strip()
        if val.startswith("[") and val.endswith("]"):
            inner = val[1:-1].strip()
            meta[key] = [x.strip() for x in inner.split(",") if x.strip()] if inner else []
        else:
            meta[key] = val.strip('"').strip("'")
    return meta, body


def inline_md(text: str) -> str:
    text = html.escape(text)

    def link(match: re.Match) -> str:
        url = clean_site_url(html.unescape(match.group(2)))
        return f'<a href="{html.escape(url, quote=True)}">{match.group(1)}</a>'

    text = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", link, text)
    text = re.sub(r"`([^`]+)`", r"<code>\1</code>", text)
    text = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", text)
    return text


def _is_table_separator(line: str) -> bool:
    stripped = line.strip()
    return stripped.startswith("|") and bool(re.fullmatch(r"[\s|:-]+", stripped)) and "-" in stripped


def _split_table_row(line: str) -> list[str]:
    stripped = line.strip()
    if stripped.startswith("|"):
        stripped = stripped[1:]
    if stripped.endswith("|"):
        stripped = stripped[:-1]
    # Keep escaped pipes (\|) inside a cell.
    cells = re.split(r"(?<!\\)\|", stripped)
    return [c.strip().replace("\\|", "|") for c in cells]


def _render_table(header: list[str], body: list[list[str]]) -> str:
    """Render a Markdown pipe table using the site's existing scrollable table classes."""
    head = "".join(f'<th scope="col">{inline_md(c)}</th>' for c in header)
    rows = []
    for row in body:
        cells = [f'<th scope="row">{inline_md(row[0])}</th>'] if row else []
        cells += [f"<td>{inline_md(c)}</td>" for c in row[1:]]
        rows.append("<tr>" + "".join(cells) + "</tr>")
    caption = re.sub(r"<[^>]+>", "", inline_md(header[0])) if header else ""
    label = html.escape(html.unescape(caption), quote=True)
    return (
        f'<div class="compare-table-wrap learn-table-wrap" role="region" tabindex="0" aria-label="{label}">'
        '<table class="compare-table learn-table">'
        f"<thead><tr>{head}</tr></thead>"
        "<tbody>" + "".join(rows) + "</tbody>"
        "</table></div>"
    )


def markdown_to_html(md: str) -> str:
    lines = md.splitlines()
    out: list[str] = []
    i = 0
    while i < len(lines):
        line = lines[i]
        if not line.strip():
            i += 1
            continue
        if line.startswith("### "):
            out.append(f"<h3>{inline_md(line[4:].strip())}</h3>")
            i += 1
            continue
        if line.startswith("## "):
            out.append(f"<h2>{inline_md(line[3:].strip())}</h2>")
            i += 1
            continue
        if line.startswith("# "):
            # Title lives in frontmatter / template; skip duplicate H1 in body.
            i += 1
            continue
        if line.lstrip().startswith("|") and i + 1 < len(lines) and _is_table_separator(lines[i + 1]):
            rows = []
            while i < len(lines) and lines[i].lstrip().startswith("|"):
                rows.append(_split_table_row(lines[i]))
                i += 1
            out.append(_render_table(rows[0], rows[2:]))
            continue
        if re.match(r"^[-*] ", line):
            items = []
            while i < len(lines) and re.match(r"^[-*] ", lines[i]):
                items.append(f"<li>{inline_md(lines[i][2:].strip())}</li>")
                i += 1
            out.append("<ul>" + "".join(items) + "</ul>")
            continue
        if re.match(r"^\d+\. ", line):
            items = []
            while i < len(lines) and re.match(r"^\d+\. ", lines[i]):
                items.append(f"<li>{inline_md(re.sub(r'^\d+\.\s+', '', lines[i]))}</li>")
                i += 1
            out.append("<ol>" + "".join(items) + "</ol>")
            continue
        para = [line]
        i += 1
        while i < len(lines) and lines[i].strip() and not lines[i].startswith("#") and not re.match(r"^[-*] ", lines[i]) and not re.match(r"^\d+\. ", lines[i]):
            para.append(lines[i])
            i += 1
        out.append(f"<p>{inline_md(' '.join(p.strip() for p in para))}</p>")
    return "\n".join(out)


def _json_ld_tag(graph: list[dict]) -> str:
    payload = {"@context": "https://schema.org", "@graph": graph}
    dumped = json.dumps(payload, ensure_ascii=False, indent=2)
    indented = "\n".join("  " + line for line in dumped.splitlines())
    return f'  <script type="application/ld+json">\n{indented}\n  </script>'


def _hub_alternate_head() -> str:
    en = f"{SITE}/learn/"
    es = f"{SITE}/es/learn/"
    return "\n".join(
        [
            f'  <link rel="alternate" hreflang="en" href="{en}">',
            f'  <link rel="alternate" hreflang="es" href="{es}">',
            f'  <link rel="alternate" hreflang="x-default" href="{en}">',
        ]
    )


def _article_json_ld(a: dict, url: str, lang: str) -> str:
    hub_name = "VeritasVPN Aprender" if lang == "es" else "VeritasVPN Learn"
    hub_url = f"{SITE}/es/learn/" if lang == "es" else f"{SITE}/learn/"
    home_url = f"{SITE}/es/" if lang == "es" else f"{SITE}/"
    home_name = "Inicio" if lang == "es" else "Home"
    graph = [
        {
            "@type": "Article",
            "headline": a["title"],
            "description": a["description"],
            "url": url,
            "inLanguage": lang,
            "dateModified": a["updated"],
            "image": f"{SITE}/assets/og-learn.png",
            "mainEntityOfPage": {"@type": "WebPage", "@id": url},
            "author": {"@type": "Organization", "name": "VeritasVPN", "url": f"{SITE}/"},
            "publisher": {
                "@type": "Organization",
                "name": "VeritasVPN",
                "url": f"{SITE}/",
                "logo": {"@type": "ImageObject", "url": f"{SITE}/assets/logo-mark.png"},
            },
        },
        {
            "@type": "BreadcrumbList",
            "itemListElement": [
                {"@type": "ListItem", "position": 1, "name": home_name, "item": home_url},
                {"@type": "ListItem", "position": 2, "name": hub_name, "item": hub_url},
                {"@type": "ListItem", "position": 3, "name": a["title"], "item": url},
            ],
        },
    ]
    return _json_ld_tag(graph)


def _hub_json_ld(title: str, description: str, url: str, lang: str) -> str:
    home_url = f"{SITE}/es/" if lang == "es" else f"{SITE}/"
    home_name = "Inicio" if lang == "es" else "Home"
    hub_name = "VeritasVPN Aprender" if lang == "es" else "VeritasVPN Learn"
    graph = [
        {
            "@type": "CollectionPage",
            "name": f"{title} — {hub_name}",
            "description": description,
            "url": url,
            "inLanguage": lang,
            "publisher": {"@type": "Organization", "name": "VeritasVPN", "url": f"{SITE}/"},
        },
        {
            "@type": "BreadcrumbList",
            "itemListElement": [
                {"@type": "ListItem", "position": 1, "name": home_name, "item": home_url},
                {"@type": "ListItem", "position": 2, "name": hub_name, "item": url},
            ],
        },
    ]
    return _json_ld_tag(graph)


def page_shell(title: str, description: str, canonical: str, body: str, active: str = "learn", lang: str = "en", extra_head: str = "", og_type: str = "article", json_ld: str = "") -> str:
    brand = "VeritasVPN Aprender" if lang == "es" else "VeritasVPN Learn"
    skip = "Saltar al contenido" if lang == "es" else "Skip to content"
    full_title = f"{title} — {brand}"
    og_locale = "es_LA" if lang == "es" else "en_US"
    og_img = f"{SITE}/assets/og-learn.png"
    head_extra = f"\n{extra_head}" if extra_head else ""
    ld_block = f"\n{json_ld}" if json_ld else ""
    return f"""<!DOCTYPE html>
<html lang="{lang}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{html.escape(full_title)}</title>
  <meta name="description" content="{html.escape(description)}">
  <link rel="canonical" href="{html.escape(canonical)}">{head_extra}
  <meta property="og:type" content="{og_type}">
  <meta property="og:site_name" content="VeritasVPN">
  <meta property="og:locale" content="{og_locale}">
  <meta property="og:title" content="{html.escape(full_title)}">
  <meta property="og:description" content="{html.escape(description)}">
  <meta property="og:url" content="{html.escape(canonical)}">
  <meta property="og:image" content="{og_img}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="{html.escape(brand)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="{html.escape(full_title)}">
  <meta name="twitter:description" content="{html.escape(description)}">
  <meta name="twitter:image" content="{og_img}">
  <meta name="twitter:image:alt" content="{html.escape(brand)}">
  <link rel="stylesheet" href="/css/style-typography1.css?v=speed9">
  <link rel="stylesheet" href="/css/learn.css">
  <link rel="stylesheet" href="/css/motion.css?v=motion1">
  {ICON_LINKS}{ld_block}
</head>
<body>
  <a class="skip-link" href="#main">{skip}</a>
{nav_html(active, lang)}
{body}
{footer_html(lang)}
  <script type="module" src="/js/site-nav.js?v=mobilefix1"></script>
</body>
</html>
"""


def load_articles(content_dir: Path = CONTENT_DIR) -> list[dict]:
    if not content_dir.is_dir():
        if content_dir == CONTENT_DIR:
            raise SystemExit(f"missing content dir: {content_dir}")
        return []
    articles = []
    for path in sorted(content_dir.glob("*.md")):
        meta, body = parse_frontmatter(path.read_text(encoding="utf-8"))
        slug = meta.get("slug") or path.stem
        cat = meta.get("category", "basics")
        if cat not in CATEGORY_LABEL:
            raise SystemExit(f"{path.name}: unknown category {cat!r}")
        articles.append(
            {
                "slug": slug,
                "en_slug": meta.get("en_slug") or slug,
                "title": meta["title"],
                "description": meta["description"],
                "category": cat,
                "related": meta.get("related") or [],
                "updated": meta.get("updated", date.today().isoformat()),
                "lede": meta.get("lede", meta["description"]),
                "body_html": markdown_to_html(body),
                "path": path,
            }
        )
    by_slug = {a["slug"]: a for a in articles}
    for a in articles:
        a["related_resolved"] = [by_slug[s] for s in a["related"] if s in by_slug]
    return articles


def alternate_head(en_slug: str, es_slug: str | None = None) -> str:
    es_s = es_slug or en_slug
    en = f"{SITE}/learn/{en_slug}"
    es = f"{SITE}/es/learn/{es_s}"
    return "\n".join(
        [
            f'  <link rel="alternate" hreflang="en" href="{en}">',
            f'  <link rel="alternate" hreflang="es" href="{es}">',
            f'  <link rel="alternate" hreflang="x-default" href="{en}">',
        ]
    )


def render_hub(articles: list[dict], lang: str = "en") -> str:
    if lang == "es":
        return _render_hub_es(articles)
    by_cat: dict[str, list] = defaultdict(list)
    for a in articles:
        by_cat[a["category"]].append(a)

    sections = []
    for key, label, blurb in CATEGORIES:
        items = by_cat.get(key) or []
        if not items:
            continue
        links = []
        for a in items:
            links.append(
                f"""        <li>
          <a href="/learn/{html.escape(a['slug'])}">
            <span class="learn-list-title">{html.escape(a['title'])}</span>
            <span class="learn-list-desc">{html.escape(a['description'])}</span>
            <span class="learn-list-meta">Read</span>
          </a>
        </li>"""
            )
        sections.append(
            f"""      <section class="learn-section" id="{html.escape(key)}" aria-labelledby="learn-{html.escape(key)}">
        <div class="learn-section-head">
          <h2 id="learn-{html.escape(key)}">{html.escape(label)}</h2>
          <p>{html.escape(blurb)}</p>
        </div>
        <ul class="learn-list">
{chr(10).join(links)}
        </ul>
      </section>"""
        )

    body = f"""  <main id="main" class="learn-page">
    <div class="container">
      <header class="learn-hero">
        <p class="learn-brand">Veritas<span class="logo-highlight">VPN</span> Learn</p>
        <h1>Cybersecurity, explained without the spin</h1>
        <p class="learn-lede">Clear guides on VPNs, DNS, leaks, and everyday privacy—so you can understand the risks before you buy protection.</p>
        <div class="learn-hero-actions">
          <a class="btn btn-primary" href="#basics">Browse topics</a>
          <a class="btn btn-outline" href="/downloads">Get VeritasVPN</a>
        </div>
      </header>
{chr(10).join(sections)}
      <aside class="learn-cta" aria-label="Try VeritasVPN">
        <h2>Need protection on the next hop?</h2>
        <p>VeritasVPN is WireGuard from Paraguay plus Veritas Shield DNS security while connected. Honest docs. Source on GitHub.</p>
        <div class="cta-row">
          <a class="btn btn-primary" href="/downloads">Download VeritasVPN</a>
          <a class="btn btn-outline" href="/check/">Privacy check</a>
          <a class="btn btn-outline" href="/#pricing">Pricing</a>
          <a class="btn btn-outline" href="/anonymous-vpn">No-email VPN</a>
          <a class="btn btn-outline" href="/crypto-vpn">Bitcoin &amp; USDC VPN</a>
          <a class="btn btn-outline" href="/paraguay-vpn">Paraguay VPN</a>
          <a class="btn btn-outline" href="/compare/">Compare VPNs</a>
        </div>
      </aside>
    </div>
  </main>"""
    hub_title = "Cybersecurity education"
    hub_desc = "Free guides on VPNs, DNS, leaks, and privacy from VeritasVPN Learn—plain language, no marketing spin."
    hub_url = f"{SITE}/learn/"
    return page_shell(
        hub_title,
        hub_desc,
        hub_url,
        body,
        extra_head=_hub_alternate_head(),
        og_type="website",
        json_ld=_hub_json_ld(hub_title, hub_desc, hub_url, "en"),
    )


def render_article(a: dict, lang: str = "en", extra_head: str = "") -> str:
    if lang == "es":
        return _render_article_es(a, extra_head)
    related = ""
    if a["related_resolved"]:
        links = "\n".join(
            f'        <li><a href="/learn/{html.escape(r["slug"])}">{html.escape(r["title"])}</a></li>'
            for r in a["related_resolved"]
        )
        related = f"""      <nav class="learn-related" aria-label="Related articles">
        <h2>Keep learning</h2>
        <ul>
{links}
        </ul>
      </nav>"""

    cat_label = CATEGORY_LABEL[a["category"]]
    body = f"""  <main id="main" class="learn-page">
    <div class="container">
      <article class="learn-article">
        <a class="learn-back" href="/learn/">← All topics</a>
        <span class="learn-kicker">{html.escape(cat_label)}</span>
        <h1>{html.escape(a['title'])}</h1>
        <p class="learn-meta">Updated {html.escape(a['updated'])}</p>
        <p class="learn-lede">{html.escape(a['lede'])}</p>
        <div class="learn-prose">
{a['body_html']}
        </div>
{related}
        <aside class="learn-cta" aria-label="Need protection">
          <h2>Need protection? Try VeritasVPN</h2>
          <p>When you want the concepts on this page applied on your device: WireGuard tunnel, Veritas Shield, and clear limits—not inflated claims.</p>
          <div class="cta-row">
            <a class="btn btn-primary" href="/downloads">Download VeritasVPN</a>
            <a class="btn btn-outline" href="/#pricing">Pricing</a>
            <a class="btn btn-outline" href="/check/">Run a privacy check</a>
          </div>
        </aside>
        <p class="learn-footer-note">Part of <a href="/learn/">VeritasVPN Learn</a>. Educational only—not legal advice.</p>
      </article>
    </div>
  </main>"""
    url = f"{SITE}/learn/{a['slug']}"
    return page_shell(a["title"], a["description"], url, body, extra_head=extra_head, og_type="article", json_ld=_article_json_ld(a, url, "en"))


CATEGORY_LABEL_ES = {
    "basics": "Conceptos",
    "threats": "Riesgos y fugas",
    "compare": "Comparar",
    "protect": "Proteger",
}


def _render_hub_es(articles: list[dict]) -> str:
    by_cat: dict[str, list] = defaultdict(list)
    for a in articles:
        by_cat[a["category"]].append(a)
    labels = {
        "basics": ("Conceptos", "Ideas de base, en castellano."),
        "threats": ("Riesgos y fugas", "Qué se ve en la red y qué no."),
        "compare": ("Comparar", "Cómo se comparan las herramientas."),
        "protect": ("Proteger", "Pasos prácticos."),
    }
    sections = []
    for key, label, blurb in ((k, *labels[k]) for k, _, _ in CATEGORIES):
        items = by_cat.get(key) or []
        if not items:
            continue
        links = []
        for a in items:
            links.append(
                f"""        <li>
          <a href="/es/learn/{html.escape(a['slug'])}">
            <span class="learn-list-title">{html.escape(a['title'])}</span>
            <span class="learn-list-desc">{html.escape(a['description'])}</span>
            <span class="learn-list-meta">Leer</span>
          </a>
        </li>"""
            )
        sections.append(
            f"""      <section class="learn-section" id="{html.escape(key)}" aria-labelledby="learn-{html.escape(key)}">
        <div class="learn-section-head">
          <h2 id="learn-{html.escape(key)}">{html.escape(label)}</h2>
          <p>{html.escape(blurb)}</p>
        </div>
        <ul class="learn-list">
{chr(10).join(links)}
        </ul>
      </section>"""
        )
    body = f"""  <main id="main" class="learn-page">
    <div class="container">
      <header class="learn-hero">
        <p class="learn-brand">Veritas<span class="logo-highlight">VPN</span> Aprender</p>
        <h1>Privacidad, sin letra chica</h1>
        <p class="learn-lede">Guías claras en castellano sobre VPN, fugas DNS, WebRTC, Wi-Fi público, WireGuard y privacidad en red — sin letra chica ni promesas infladas.</p>
        <div class="learn-hero-actions">
          <a class="btn btn-primary" href="#basics">Ver temas</a>
          <a class="btn btn-outline" href="/downloads">Obtener VeritasVPN</a>
        </div>
      </header>
{chr(10).join(sections)}
      <aside class="learn-cta" aria-label="Probar VeritasVPN">
        <h2>¿Quieres protección en el siguiente salto?</h2>
        <p>VeritasVPN es WireGuard desde Paraguay, más la seguridad DNS de Veritas Shield mientras estás conectado. Documentación honesta. Código en GitHub.</p>
        <div class="cta-row">
          <a class="btn btn-primary" href="/downloads">Descargar VeritasVPN</a>
          <a class="btn btn-outline" href="/es/check/">Comprobación de privacidad</a>
          <a class="btn btn-outline" href="/es/#pricing">Precios</a>
          <a class="btn btn-outline" href="/es/vpn-sin-correo">VPN sin correo</a>
          <a class="btn btn-outline" href="/es/vpn-bitcoin">VPN con Bitcoin y USDC</a>
          <a class="btn btn-outline" href="/es/vpn-paraguay">VPN en Paraguay</a>
          <a class="btn btn-outline" href="/es/comparar/">Comparar VPNs</a>
        </div>
      </aside>
    </div>
  </main>"""
    hub_title = "Educación en ciberseguridad"
    hub_desc = "Guías en castellano sobre VPN, fugas DNS, WebRTC, Wi-Fi público, WireGuard y privacidad en línea de VeritasVPN Aprender."
    hub_url = f"{SITE}/es/learn/"
    return page_shell(
        hub_title,
        hub_desc,
        hub_url,
        body,
        lang="es",
        extra_head=_hub_alternate_head(),
        og_type="website",
        json_ld=_hub_json_ld(hub_title, hub_desc, hub_url, "es"),
    )


def _render_article_es(a: dict, extra_head: str) -> str:
    related = ""
    if a["related_resolved"]:
        links = "\n".join(
            f'        <li><a href="{html.escape(r.get("href") or "/learn/" + r["slug"])}">{html.escape(r["title"])}</a></li>'
            for r in a["related_resolved"]
        )
        related = f"""      <nav class="learn-related" aria-label="Artículos relacionados">
        <h2>Sigue leyendo</h2>
        <ul>
{links}
        </ul>
      </nav>"""
    cat_label = CATEGORY_LABEL_ES.get(a["category"], a["category"])
    body = f"""  <main id="main" class="learn-page">
    <div class="container">
      <article class="learn-article">
        <a class="learn-back" href="/es/learn/">← Todos los temas</a>
        <span class="learn-kicker">{html.escape(cat_label)}</span>
        <h1>{html.escape(a['title'])}</h1>
        <p class="learn-meta">Actualizado {html.escape(a['updated'])}</p>
        <p class="learn-lede">{html.escape(a['lede'])}</p>
        <div class="learn-prose">
{a['body_html']}
        </div>
{related}
        <aside class="learn-cta" aria-label="Hace falta protección">
          <h2>¿Quieres aplicar esto en el dispositivo?</h2>
          <p>Cuando quieras llevar estos conceptos al dispositivo: túnel WireGuard, Veritas Shield y límites claros. Sin promesas infladas.</p>
          <div class="cta-row">
            <a class="btn btn-primary" href="/downloads">Descargar VeritasVPN</a>
            <a class="btn btn-outline" href="/#pricing">Precios</a>
            <a class="btn btn-outline" href="/es/check/">Ejecutar una comprobación</a>
          </div>
        </aside>
        <p class="learn-footer-note">Parte de <a href="/es/learn/">VeritasVPN Aprender</a>. Solo es material educativo. No es asesoría legal.</p>
      </article>
    </div>
  </main>"""
    url = f"{SITE}/es/learn/{a['slug']}"
    return page_shell(
        a["title"],
        a["description"],
        url,
        body,
        lang="es",
        extra_head=extra_head,
        og_type="article",
        json_ld=_article_json_ld(a, url, "es"),
    )


LEARN_SITEMAP_START = "  <!-- LEARN_SITEMAP_START -->"
LEARN_SITEMAP_END = "  <!-- LEARN_SITEMAP_END -->"


def _xhtml_links(en_url: str, es_url: str) -> list[str]:
    return [
        f'    <xhtml:link rel="alternate" hreflang="en" href="{en_url}"/>',
        f'    <xhtml:link rel="alternate" hreflang="es" href="{es_url}"/>',
        f'    <xhtml:link rel="alternate" hreflang="x-default" href="{en_url}"/>',
    ]


def update_sitemap(articles: list[dict], es_articles: list[dict] | None = None) -> None:
    es_articles = es_articles or []
    en_to_es = {a["en_slug"]: a["slug"] for a in es_articles}
    entries = [
        "  <url>",
        f"    <loc>{SITE}/learn/</loc>",
        "    <changefreq>weekly</changefreq>",
        "    <priority>0.9</priority>",
        *(_xhtml_links(f"{SITE}/learn/", f"{SITE}/es/learn/") if es_articles else []),
        "  </url>",
    ]
    for a in articles:
        rows = [
            "  <url>",
            f"    <loc>{SITE}/learn/{a['slug']}</loc>",
            "    <changefreq>monthly</changefreq>",
            "    <priority>0.7</priority>",
        ]
        if a["slug"] in en_to_es:
            rows.extend(_xhtml_links(f"{SITE}/learn/{a['slug']}", f"{SITE}/es/learn/{en_to_es[a['slug']]}"))
        rows.append("  </url>")
        entries.extend(rows)
    if es_articles:
        entries.extend(
            [
                "  <url>",
                f"    <loc>{SITE}/es/learn/</loc>",
                "    <changefreq>weekly</changefreq>",
                "    <priority>0.6</priority>",
                *_xhtml_links(f"{SITE}/learn/", f"{SITE}/es/learn/"),
                "  </url>",
            ]
        )
        for a in es_articles:
            rows = [
                "  <url>",
                f"    <loc>{SITE}/es/learn/{a['slug']}</loc>",
                "    <changefreq>monthly</changefreq>",
                "    <priority>0.6</priority>",
            ]
            rows.extend(_xhtml_links(f"{SITE}/learn/{a['en_slug']}", f"{SITE}/es/learn/{a['slug']}"))
            rows.append("  </url>")
            entries.extend(rows)
    block = LEARN_SITEMAP_START + "\n" + "\n".join(entries) + "\n" + LEARN_SITEMAP_END

    text = SITEMAP.read_text(encoding="utf-8")
    if LEARN_SITEMAP_START in text and LEARN_SITEMAP_END in text:
        text = re.sub(
            re.escape(LEARN_SITEMAP_START) + r".*?" + re.escape(LEARN_SITEMAP_END),
            block,
            text,
            flags=re.S,
        )
    else:
        text = text.replace("</urlset>", block + "\n</urlset>")
    SITEMAP.write_text(text, encoding="utf-8")


def _resolve_es_related(es_articles: list[dict], en_articles: list[dict]) -> None:
    en_by = {a["slug"]: a for a in en_articles}
    es_by = {a["slug"]: a for a in es_articles}
    es_by_en = {a["en_slug"]: a for a in es_articles}
    for article in es_articles:
        resolved = []
        for slug in article["related"]:
            if slug in es_by:
                item = dict(es_by[slug])
                item["href"] = f"/es/learn/{item['slug']}"
                resolved.append(item)
            elif slug in es_by_en:
                item = dict(es_by_en[slug])
                item["href"] = f"/es/learn/{item['slug']}"
                resolved.append(item)
            elif slug in en_by:
                item = dict(en_by[slug])
                item["href"] = f"/learn/{slug}"
                resolved.append(item)
        article["related_resolved"] = resolved


def main() -> int:
    articles = load_articles()
    if len(articles) < 1:
        print("no articles found", file=sys.stderr)
        return 1
    es_dir = CONTENT_DIR / "es"
    es_articles = load_articles(es_dir)
    _resolve_es_related(es_articles, articles)
    en_to_es = {a["en_slug"]: a["slug"] for a in es_articles}

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    # Remove previously generated article HTML (keep content/)
    for old in OUT_DIR.glob("*.html"):
        old.unlink()

    (OUT_DIR / "index.html").write_text(render_hub(articles), encoding="utf-8")
    for a in articles:
        extra = alternate_head(a["slug"], en_to_es[a["slug"]]) if a["slug"] in en_to_es else ""
        (OUT_DIR / f"{a['slug']}.html").write_text(render_article(a, extra_head=extra), encoding="utf-8")

    if es_articles:
        es_out = ROOT / "website" / "es" / "learn"
        es_out.mkdir(parents=True, exist_ok=True)
        for old in es_out.glob("*.html"):
            old.unlink()
        (es_out / "index.html").write_text(render_hub(es_articles, "es"), encoding="utf-8")
        for a in es_articles:
            (es_out / f"{a['slug']}.html").write_text(
                render_article(a, "es", alternate_head(a["en_slug"], a["slug"])),
                encoding="utf-8",
            )

    update_sitemap(articles, es_articles)
    print(f"generated {len(articles)} articles + hub → {OUT_DIR}")
    if es_articles:
        print(f"generated {len(es_articles)} Spanish articles + hub")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
