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


# —— PR 4: premium Learn shell (EN + ES) ————————————————————————————————
import unicodedata

UI = {
    "en": {
        "lang_label": "Language", "toc": "On this page", "read": "Read",
        "topics": "Topics", "guides": "Guides",
    },
    "es": {
        "lang_label": "Idioma", "toc": "En esta página", "read": "Leer",
        "topics": "Temas", "guides": "Guías",
    },
}


def _slugify(text: str) -> str:
    text = html.unescape(re.sub(r"<[^>]+>", "", text)).lower()
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = re.sub(r"[^a-z0-9]+", "-", text).strip("-")
    return text or "section"


def add_heading_ids(body_html: str) -> tuple[str, list[tuple[str, str]]]:
    """Give every body <h2> a stable id and return the (id, text) list for the TOC."""
    toc: list[tuple[str, str]] = []
    used: dict[str, int] = {}

    def repl(m: re.Match) -> str:
        inner = m.group(1)
        base = _slugify(inner)
        n = used.get(base, 0)
        used[base] = n + 1
        hid = base if n == 0 else f"{base}-{n + 1}"
        label = html.unescape(re.sub(r"<[^>]+>", "", inner)).strip()
        toc.append((hid, label))
        return f'<h2 id="{hid}">{inner}</h2>'

    return re.sub(r"<h2>(.*?)</h2>", repl, body_html, flags=re.S), toc


def lang_switch(lang: str, en_href: str, es_href: str) -> str:
    cur_en = ' aria-current="true"' if lang == "en" else ""
    cur_es = ' aria-current="true"' if lang == "es" else ""
    return f"""    <div class="pp-lang pp-learn-lang">
      <nav class="pp-lang-switch" aria-label="{UI[lang]['lang_label']}">
        <a href="{en_href}" hreflang="en" lang="en"{cur_en}>EN</a>
        <a href="{es_href}" hreflang="es" lang="es"{cur_es}>ES</a>
      </nav>
    </div>"""


BACKDROP = """  <div class="pp-backdrop" aria-hidden="true">
    <div class="pp-aurora"></div>
    <div class="pp-grid"></div>
  </div>"""

HUB_ART = """        <svg class="pp-draw pp-learn-art pp-learn-art--hub" data-reveal viewBox="0 0 360 240" aria-hidden="true" focusable="false" fill="none" stroke-linecap="round" stroke-linejoin="round">
          <circle class="pp-learn-orbit" cx="180" cy="120" r="96" stroke="rgba(0,210,255,.28)" stroke-width="1.2" stroke-dasharray="3 7"/>
          <circle class="pp-learn-orbit pp-learn-orbit--inner" cx="180" cy="120" r="62" stroke="rgba(120,150,255,.28)" stroke-width="1.2" stroke-dasharray="2 6"/>
          <path d="M180 120 84 62M180 120 276 58M180 120 300 150M180 120 246 204M180 120 104 196M180 120 58 128" stroke="rgba(0,210,255,.55)" stroke-width="1.6"/>
          <path d="M84 62 276 58 300 150 246 204 104 196 58 128Z" stroke="rgba(150,190,230,.22)" stroke-width="1"/>
          <circle cx="180" cy="120" r="26" stroke="#38dcff" stroke-width="2"/>
          <path d="M180 106l12 5v9c0 8-5 13-12 16-7-3-12-8-12-16v-9z" stroke="#cfefff" stroke-width="1.8"/>
          <circle cx="84" cy="62" r="11" stroke="#8fe6ff" stroke-width="1.8"/>
          <circle cx="276" cy="58" r="11" stroke="#8fe6ff" stroke-width="1.8"/>
          <circle cx="300" cy="150" r="11" stroke="#8fe6ff" stroke-width="1.8"/>
          <circle cx="246" cy="204" r="11" stroke="#8fe6ff" stroke-width="1.8"/>
          <circle cx="104" cy="196" r="11" stroke="#8fe6ff" stroke-width="1.8"/>
          <circle cx="58" cy="128" r="11" stroke="#8fe6ff" stroke-width="1.8"/>
        </svg>"""

ARTICLE_ART = {
    "basics": """<circle cx="40" cy="60" r="18" stroke="#38dcff" stroke-width="2"/><path d="M58 60h44" stroke="#8fe6ff" stroke-width="1.8"/><rect x="102" y="42" width="56" height="36" rx="8" stroke="#8fe6ff" stroke-width="1.8"/><path d="M158 60h42" stroke="#8fe6ff" stroke-width="1.8"/><circle cx="220" cy="60" r="18" stroke="#38dcff" stroke-width="2"/><path d="M32 60h16M212 60h16" stroke="#cfefff" stroke-width="1.6"/>""",
    "threats": """<path d="M130 22l44 16v26c0 24-18 40-44 48-26-8-44-24-44-48V38z" stroke="#38dcff" stroke-width="2"/><path d="M130 50v20M130 80v2" stroke="#cfefff" stroke-width="2.4"/><path d="M30 96c30-30 60 30 90 0" stroke="rgba(255,120,140,.7)" stroke-width="1.6" stroke-dasharray="4 5"/><path d="M140 96c30-30 60 30 90 0" stroke="rgba(255,120,140,.7)" stroke-width="1.6" stroke-dasharray="4 5"/>""",
    "compare": """<rect x="26" y="26" width="92" height="68" rx="12" stroke="#38dcff" stroke-width="2"/><rect x="142" y="26" width="92" height="68" rx="12" stroke="#8f9dff" stroke-width="2"/><path d="M46 50h52M46 68h36M162 50h52M162 68h36" stroke="#cfefff" stroke-width="1.6"/><path d="M124 60h12" stroke="rgba(150,190,230,.5)" stroke-width="1.6"/>""",
    "protect": """<path d="M130 20l46 17v27c0 25-19 42-46 50-27-8-46-25-46-50V37z" stroke="#38dcff" stroke-width="2"/><path d="M112 66l13 13 25-27" stroke="#7dffc4" stroke-width="2.6"/><path d="M40 60h36M184 60h36" stroke="rgba(0,210,255,.5)" stroke-width="1.6" stroke-dasharray="3 5"/>""",
}


def article_art(category: str) -> str:
    shapes = ARTICLE_ART.get(category, ARTICLE_ART["basics"])
    return (
        '<svg class="pp-draw pp-learn-art pp-learn-art--article" data-reveal viewBox="0 0 260 120" '
        'aria-hidden="true" focusable="false" fill="none" stroke-linecap="round" stroke-linejoin="round">'
        + shapes + "</svg>"
    )


def render_toc(toc: list[tuple[str, str]], lang: str) -> str:
    if len(toc) < 2:
        return ""
    label = UI[lang]["toc"]
    items = "\n".join(f'            <li><a href="#{hid}">{html.escape(text)}</a></li>' for hid, text in toc)
    return f"""      <aside class="pp-learn-aside">
        <nav class="pp-toc pp-toc--sticky pp-learn-toc" data-pp-toc aria-label="{label}">
          <details class="pp-toc-mobile pp-learn-toc-box">
            <summary>{label}</summary>
            <p class="pp-learn-toc-title" aria-hidden="true">{label}</p>
            <ol>
{items}
            </ol>
          </details>
        </nav>
      </aside>"""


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
  <link rel="stylesheet" href="/css/premium-pages.css?v=pp4">
  {ICON_LINKS}{ld_block}
</head>
<body>
  <a class="skip-link" href="#main">{skip}</a>
{nav_html(active, lang)}
{body}
{footer_html(lang)}
  <script type="module" src="/js/site-nav.js?v=mobilefix1"></script>
  <script type="module" src="/js/premium-pages.js?v=pp4"></script>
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


CATEGORY_LABEL_ES = {
    "basics": "Conceptos",
    "threats": "Riesgos y fugas",
    "compare": "Comparar",
    "protect": "Proteger",
}


def _hub_sections(articles: list[dict], lang: str) -> str:
    by_cat: dict[str, list] = defaultdict(list)
    for a in articles:
        by_cat[a["category"]].append(a)
    if lang == "es":
        labels = {
            "basics": ("Conceptos", "Ideas de base, en castellano."),
            "threats": ("Riesgos y fugas", "Qué se ve en la red y qué no."),
            "compare": ("Comparar", "Cómo se comparan las herramientas."),
            "protect": ("Proteger", "Pasos prácticos."),
        }
        cats = [(k, *labels[k]) for k, _, _ in CATEGORIES]
        prefix = "/es/learn/"
    else:
        cats = list(CATEGORIES)
        prefix = "/learn/"
    read = UI[lang]["read"]
    sections = []
    for key, label, blurb in cats:
        items = by_cat.get(key) or []
        if not items:
            continue
        links = []
        for a in items:
            links.append(
                f"""          <li data-reveal>
            <a class="pp-card pp-card--lift pp-learn-topic" data-spotlight href="{prefix}{html.escape(a['slug'])}">
              <span class="learn-list-title">{html.escape(a['title'])}</span>
              <span class="learn-list-desc">{html.escape(a['description'])}</span>
              <span class="learn-list-meta">{read} <span class="pp-learn-arrow" aria-hidden="true">→</span></span>
            </a>
          </li>"""
            )
        sections.append(
            f"""      <section class="learn-section pp-learn-section" id="{html.escape(key)}" aria-labelledby="learn-{html.escape(key)}" data-reveal>
        <div class="learn-section-head pp-learn-section-head">
          <h2 id="learn-{html.escape(key)}">{html.escape(label)}</h2>
          <p>{html.escape(blurb)}</p>
          <span class="pp-learn-count" aria-hidden="true">{len(items)}</span>
        </div>
        <ul class="learn-list pp-learn-topics" data-stagger>
{chr(10).join(links)}
        </ul>
      </section>"""
        )
    return chr(10).join(sections)


def _hub_chips(articles: list[dict], lang: str) -> str:
    present = {a["category"] for a in articles}
    if lang == "es":
        names = CATEGORY_LABEL_ES
    else:
        names = CATEGORY_LABEL
    chips = [
        f'          <li><a href="#{k}">{html.escape(names[k])}</a></li>'
        for k, _, _ in CATEGORIES
        if k in present
    ]
    label = UI[lang]["topics"]
    return f"""        <nav class="pp-learn-chips" aria-label="{label}">
          <ul>
{chr(10).join(chips)}
          </ul>
        </nav>"""


def render_hub(articles: list[dict], lang: str = "en") -> str:
    if lang == "es":
        return _render_hub_es(articles)
    body = f"""  <div class="pp-progress" aria-hidden="true"></div>
  <main id="main" class="learn-page pp-learn pp-learn-hub">
{BACKDROP}
    <div class="pp-learn-wrap">
{lang_switch("en", "/learn/", "/es/learn/")}
      <header class="learn-hero pp-learn-hero">
        <div class="pp-learn-hero-copy pp-hero-in">
          <p class="learn-brand">Veritas<span class="logo-highlight">VPN</span> Learn</p>
          <h1 class="pp-sheen">Cybersecurity, explained without the spin</h1>
          <p class="learn-lede">Clear guides on VPNs, DNS, leaks, and everyday privacy—so you can understand the risks before you buy protection.</p>
          <div class="learn-hero-actions">
            <a class="btn btn-primary pp-magnetic pp-shine" href="#basics">Browse topics</a>
            <a class="btn btn-outline pp-shine" href="/downloads">Get VeritasVPN</a>
          </div>
{_hub_chips(articles, "en")}
        </div>
{HUB_ART}
      </header>
{_hub_sections(articles, "en")}
      <aside class="learn-cta pp-border pp-learn-cta" aria-label="Try VeritasVPN" data-reveal>
        <h2>Need protection on the next hop?</h2>
        <p>VeritasVPN is WireGuard from Paraguay plus Veritas Shield DNS security while connected. Honest docs. Source on GitHub.</p>
        <div class="cta-row">
          <a class="btn btn-primary pp-magnetic pp-shine" href="/downloads">Download VeritasVPN</a>
          <a class="btn btn-outline pp-shine" href="/check/">Privacy check</a>
          <a class="btn btn-outline pp-shine" href="/#pricing">Pricing</a>
          <a class="btn btn-outline pp-shine" href="/anonymous-vpn">No-email VPN</a>
          <a class="btn btn-outline pp-shine" href="/crypto-vpn">Bitcoin &amp; USDC VPN</a>
          <a class="btn btn-outline pp-shine" href="/paraguay-vpn">Paraguay VPN</a>
          <a class="btn btn-outline pp-shine" href="/compare/">Compare VPNs</a>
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


def _render_hub_es(articles: list[dict]) -> str:
    body = f"""  <div class="pp-progress" aria-hidden="true"></div>
  <main id="main" class="learn-page pp-learn pp-learn-hub">
{BACKDROP}
    <div class="pp-learn-wrap">
{lang_switch("es", "/learn/", "/es/learn/")}
      <header class="learn-hero pp-learn-hero">
        <div class="pp-learn-hero-copy pp-hero-in">
          <p class="learn-brand">Veritas<span class="logo-highlight">VPN</span> Aprender</p>
          <h1 class="pp-sheen">Privacidad, sin letra chica</h1>
          <p class="learn-lede">Guías claras en castellano sobre VPN, fugas DNS, WebRTC, Wi-Fi público, WireGuard y privacidad en red — sin letra chica ni promesas infladas.</p>
          <div class="learn-hero-actions">
            <a class="btn btn-primary pp-magnetic pp-shine" href="#basics">Ver temas</a>
            <a class="btn btn-outline pp-shine" href="/es/downloads">Obtener VeritasVPN</a>
          </div>
{_hub_chips(articles, "es")}
        </div>
{HUB_ART}
      </header>
{_hub_sections(articles, "es")}
      <aside class="learn-cta pp-border pp-learn-cta" aria-label="Probar VeritasVPN" data-reveal>
        <h2>¿Quieres protección en el siguiente salto?</h2>
        <p>VeritasVPN es WireGuard desde Paraguay, más la seguridad DNS de Veritas Shield mientras estás conectado. Documentación honesta. Código en GitHub.</p>
        <div class="cta-row">
          <a class="btn btn-primary pp-magnetic pp-shine" href="/es/downloads">Descargar VeritasVPN</a>
          <a class="btn btn-outline pp-shine" href="/es/check/">Comprobación de privacidad</a>
          <a class="btn btn-outline pp-shine" href="/es/#pricing">Precios</a>
          <a class="btn btn-outline pp-shine" href="/es/vpn-sin-correo">VPN sin correo</a>
          <a class="btn btn-outline pp-shine" href="/es/vpn-bitcoin">VPN con Bitcoin y USDC</a>
          <a class="btn btn-outline pp-shine" href="/es/vpn-paraguay">VPN en Paraguay</a>
          <a class="btn btn-outline pp-shine" href="/es/comparar/">Comparar VPNs</a>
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


def _related_cards(items: list[dict], lang: str) -> str:
    if not items:
        return ""
    if lang == "es":
        nav_label, heading = "Artículos relacionados", "Sigue leyendo"
    else:
        nav_label, heading = "Related articles", "Keep learning"
    cards = []
    for r in items:
        href = r.get("href") or "/learn/" + r["slug"]
        cat = r.get("category", "")
        cat_label = (CATEGORY_LABEL_ES if lang == "es" else CATEGORY_LABEL).get(cat, "")
        cards.append(
            f"""          <li data-reveal>
            <a class="pp-card pp-card--lift pp-learn-related-card" data-spotlight href="{html.escape(href)}">
              <span class="pp-learn-related-cat">{html.escape(cat_label)}</span>
              <span class="pp-learn-related-title">{html.escape(r["title"])}</span>
              <span class="pp-learn-related-desc">{html.escape(r["description"])}</span>
              <span class="pp-learn-arrow" aria-hidden="true">→</span>
            </a>
          </li>"""
        )
    return f"""        <nav class="learn-related pp-learn-related" aria-label="{nav_label}" aria-labelledby="learn-related-title">
          <h2 id="learn-related-title">{heading}</h2>
          <ul class="pp-learn-related-grid" data-stagger>
{chr(10).join(cards)}
          </ul>
        </nav>"""


def _article_body(a: dict, lang: str, es_href: str | None) -> str:
    prose, toc = add_heading_ids(a["body_html"])
    toc_html = render_toc(toc, lang)
    if lang == "es":
        back_href, back_text = "/es/learn/", "← Todos los temas"
        cat_label = CATEGORY_LABEL_ES.get(a["category"], a["category"])
        meta = "Actualizado"
        en_href = f"/learn/{a['en_slug']}"
        switch = lang_switch("es", en_href, f"/es/learn/{a['slug']}")
        cta = """        <aside class="learn-cta pp-border pp-learn-cta" aria-label="Hace falta protección" data-reveal>
          <h2>¿Quieres aplicar esto en el dispositivo?</h2>
          <p>Cuando quieras llevar estos conceptos al dispositivo: túnel WireGuard, Veritas Shield y límites claros. Sin promesas infladas.</p>
          <div class="cta-row">
            <a class="btn btn-primary pp-magnetic pp-shine" href="/es/downloads">Descargar VeritasVPN</a>
            <a class="btn btn-outline pp-shine" href="/es/#pricing">Precios</a>
            <a class="btn btn-outline pp-shine" href="/es/check/">Ejecutar una comprobación</a>
          </div>
        </aside>"""
        note = '<p class="learn-footer-note">Parte de <a href="/es/learn/">VeritasVPN Aprender</a>. Solo es material educativo. No es asesoría legal.</p>'
    else:
        back_href, back_text = "/learn/", "← All topics"
        cat_label = CATEGORY_LABEL[a["category"]]
        meta = "Updated"
        switch = lang_switch("en", f"/learn/{a['slug']}", es_href) if es_href else ""
        cta = """        <aside class="learn-cta pp-border pp-learn-cta" aria-label="Need protection" data-reveal>
          <h2>Need protection? Try VeritasVPN</h2>
          <p>When you want the concepts on this page applied on your device: WireGuard tunnel, Veritas Shield, and clear limits—not inflated claims.</p>
          <div class="cta-row">
            <a class="btn btn-primary pp-magnetic pp-shine" href="/downloads">Download VeritasVPN</a>
            <a class="btn btn-outline pp-shine" href="/#pricing">Pricing</a>
            <a class="btn btn-outline pp-shine" href="/check/">Run a privacy check</a>
          </div>
        </aside>"""
        note = '<p class="learn-footer-note">Part of <a href="/learn/">VeritasVPN Learn</a>. Educational only—not legal advice.</p>'
    layout_class = "pp-learn-layout" if toc_html else "pp-learn-layout pp-learn-layout--solo"
    return f"""  <div class="pp-progress" aria-hidden="true"></div>
  <main id="main" class="learn-page pp-learn pp-learn-article-page">
{BACKDROP}
    <div class="pp-learn-wrap">
{switch}
      <div class="{layout_class}">
{toc_html}
      <article class="learn-article pp-learn-article">
        <header class="pp-learn-head pp-hero-in">
          <div class="pp-learn-crumbs">
            <a class="learn-back pp-learn-back" href="{back_href}">{back_text}</a>
            <span class="learn-kicker pp-learn-kicker">{html.escape(cat_label)}</span>
          </div>
          <h1 class="pp-sheen">{html.escape(a['title'])}</h1>
          <p class="learn-meta">{meta} <time datetime="{html.escape(a['updated'])}">{html.escape(a['updated'])}</time></p>
          <p class="learn-lede">{html.escape(a['lede'])}</p>
          {article_art(a['category'])}
        </header>
        <div class="learn-prose">
{prose}
        </div>
{_related_cards(a["related_resolved"], lang)}
{cta}
        {note}
      </article>
      </div>
    </div>
  </main>"""


def render_article(a: dict, lang: str = "en", extra_head: str = "", es_slug: str | None = None) -> str:
    if lang == "es":
        return _render_article_es(a, extra_head)
    body = _article_body(a, "en", f"/es/learn/{es_slug}" if es_slug else None)
    url = f"{SITE}/learn/{a['slug']}"
    return page_shell(a["title"], a["description"], url, body, extra_head=extra_head, og_type="article", json_ld=_article_json_ld(a, url, "en"))


def _render_article_es(a: dict, extra_head: str) -> str:
    body = _article_body(a, "es", None)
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
        (OUT_DIR / f"{a['slug']}.html").write_text(render_article(a, extra_head=extra, es_slug=en_to_es.get(a["slug"])), encoding="utf-8")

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
