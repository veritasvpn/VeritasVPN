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
ES_CONTENT_DIR = CONTENT_DIR / "es"
OUT_DIR = ROOT / "website" / "learn"
ES_OUT_DIR = ROOT / "website" / "es" / "learn"
SITEMAP = ROOT / "website" / "sitemap.xml"
SITE = "https://veritasvpn.cloud"

sys.path.insert(0, str(ROOT / "scripts"))
from site_nav import ICON_LINKS, clean_site_url, footer_html, hreflang_html, nav_html  # noqa: E402

CATEGORIES = [
    ("basics", "Basics", "Core ideas behind private networking."),
    ("threats", "Threats & leaks", "How exposure happens on the open internet."),
    ("compare", "Compare", "How VPNs sit next to proxies, Tor, and other tools."),
    ("protect", "Protect", "Practical steps and product concepts."),
]

CATEGORY_LABEL = {k: label for k, label, _ in CATEGORIES}
ES_CATEGORY_LABEL = {
    "basics": "Conceptos",
    "threats": "Amenazas",
    "compare": "Comparar",
    "protect": "Proteger",
}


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


def page_shell(
    title: str,
    description: str,
    canonical: str,
    body: str,
    active: str = "learn",
    lang: str = "en",
    rel: str = "",
    extra_head: str = "",
) -> str:
    suffix = "VeritasVPN Learn" if lang == "en" else "VeritasVPN"
    skip = "Skip to content" if lang == "en" else "Saltar al contenido"
    head_extra = f"\n{extra_head}" if extra_head else ""
    return f"""<!DOCTYPE html>
<html lang="{lang}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{html.escape(title)} — {suffix}</title>
  <meta name="description" content="{html.escape(description)}">
  <link rel="canonical" href="{html.escape(canonical)}">{head_extra}
  <link rel="stylesheet" href="/css/style-typography1.css">
  <link rel="stylesheet" href="/css/learn.css">
  {ICON_LINKS}
</head>
<body>
  <a class="skip-link" href="#main">{skip}</a>
{nav_html(active, rel)}
{body}
{footer_html(lang)}
  <script type="module" src="/js/site-nav.js?v=mobilefix1"></script>
</body>
</html>
"""


def load_articles(content_dir: Path, catalog: dict | None = None) -> list[dict]:
    if not content_dir.is_dir():
        raise SystemExit(f"missing content dir: {content_dir}")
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
    by_slug = catalog if catalog is not None else {a["slug"]: a for a in articles}
    for a in articles:
        a["related_resolved"] = [by_slug[s] for s in a["related"] if s in by_slug]
    return articles


def render_hub(articles: list[dict]) -> str:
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
        </div>
      </aside>
    </div>
  </main>"""
    return page_shell(
        "Cybersecurity education",
        "Free guides on VPNs, DNS, leaks, and privacy from VeritasVPN Learn—plain language, no marketing spin.",
        f"{SITE}/learn/",
        body,
        rel="learn/index.html",
    )


def render_article(a: dict, lang: str = "en", es_slugs: set[str] | None = None) -> str:
    es_slugs = es_slugs or set()
    if lang == "es":
        back = "← Guías (en inglés)"
        updated = "Actualizado"
        related_h = "En inglés"
        related_label = "Artículos en inglés"
        cta_label = "Si quieres protección"
        cta_h = "¿Quieres aplicar esto en el dispositivo?"
        cta_p = "Cuando quieras pasar de la explicación al túnel: WireGuard, Veritas Shield y límites claros. Sin promesas infladas."
        cta_download = "Descargar VeritasVPN"
        cta_pricing = "Precios"
        cta_check = "Ejecutar una comprobación"
        check_href = "/es/check/"
        note = 'Parte de <a href="/learn/">VeritasVPN Learn</a> (el índice sigue en inglés). Solo es educativo: no es asesoría legal.'
        cat_label = ES_CATEGORY_LABEL[a["category"]]
        rel = f"es/learn/{a['slug']}.html"
        canonical = f"{SITE}/es/learn/{a['slug']}"
    else:
        back = "← All topics"
        updated = "Updated"
        related_h = "Keep learning"
        related_label = "Related articles"
        cta_label = "Need protection"
        cta_h = "Need protection? Try VeritasVPN"
        cta_p = "When you want the concepts on this page applied on your device: WireGuard tunnel, Veritas Shield, and clear limits—not inflated claims."
        cta_download = "Download VeritasVPN"
        cta_pricing = "Pricing"
        cta_check = "Run a privacy check"
        check_href = "/check/"
        note = 'Part of <a href="/learn/">VeritasVPN Learn</a>. Educational only—not legal advice.'
        cat_label = CATEGORY_LABEL[a["category"]]
        rel = f"learn/{a['slug']}.html"
        canonical = f"{SITE}/learn/{a['slug']}"

    related = ""
    if a["related_resolved"]:
        links = "\n".join(
            f'        <li><a href="/learn/{html.escape(r["slug"])}">{html.escape(r["title"])}</a></li>'
            for r in a["related_resolved"]
        )
        related = f"""      <nav class="learn-related" aria-label="{html.escape(related_label)}">
        <h2>{html.escape(related_h)}</h2>
        <ul>
{links}
        </ul>
      </nav>"""

    extra_head = ""
    if lang == "es" or a["slug"] in es_slugs:
        en_url = f"{SITE}/learn/{a['slug']}"
        es_url = f"{SITE}/es/learn/{a['slug']}"
        extra_head = hreflang_html(en_url, es_url) + "\n" + _article_json_ld(a, lang, canonical)

    body = f"""  <main id="main" class="learn-page">
    <div class="container">
      <article class="learn-article">
        <a class="learn-back" href="/learn/">{back}</a>
        <span class="learn-kicker">{html.escape(cat_label)}</span>
        <h1>{html.escape(a['title'])}</h1>
        <p class="learn-meta">{updated} {html.escape(a['updated'])}</p>
        <p class="learn-lede">{html.escape(a['lede'])}</p>
        <div class="learn-prose">
{a['body_html']}
        </div>
{related}
        <aside class="learn-cta" aria-label="{html.escape(cta_label)}">
          <h2>{html.escape(cta_h)}</h2>
          <p>{html.escape(cta_p)}</p>
          <div class="cta-row">
            <a class="btn btn-primary" href="/downloads">{cta_download}</a>
            <a class="btn btn-outline" href="/#pricing">{cta_pricing}</a>
            <a class="btn btn-outline" href="{check_href}">{cta_check}</a>
          </div>
        </aside>
        <p class="learn-footer-note">{note}</p>
      </article>
    </div>
  </main>"""
    return page_shell(
        a["title"],
        a["description"],
        canonical,
        body,
        lang=lang,
        rel=rel,
        extra_head=extra_head,
    )


LEARN_SITEMAP_START = "  <!-- LEARN_SITEMAP_START -->"
LEARN_SITEMAP_END = "  <!-- LEARN_SITEMAP_END -->"


def _article_json_ld(a: dict, lang: str, canonical: str) -> str:
    home = "Home" if lang == "en" else "Inicio"
    learn = "Learn" if lang == "en" else "Aprender"
    payload = {
        "@context": "https://schema.org",
        "@graph": [
            {
                "@type": "Article",
                "headline": a["title"],
                "description": a["description"],
                "dateModified": a["updated"],
                "inLanguage": lang,
                "mainEntityOfPage": canonical,
                "author": {"@type": "Organization", "name": "VeritasVPN", "url": f"{SITE}/"},
                "publisher": {"@type": "Organization", "name": "VeritasVPN", "url": f"{SITE}/"},
            },
            {
                "@type": "BreadcrumbList",
                "itemListElement": [
                    {"@type": "ListItem", "position": 1, "name": home, "item": f"{SITE}/"},
                    {"@type": "ListItem", "position": 2, "name": learn, "item": f"{SITE}/learn/"},
                    {"@type": "ListItem", "position": 3, "name": a["title"], "item": canonical},
                ],
            },
        ],
    }
    text = json.dumps(payload, ensure_ascii=False, indent=2).replace("<", "\\u003c")
    return f'  <script type="application/ld+json">\n{text}\n  </script>'


def _xhtml_alternates(en_url: str, es_url: str) -> list[str]:
    return [
        f'    <xhtml:link rel="alternate" hreflang="en" href="{en_url}"/>',
        f'    <xhtml:link rel="alternate" hreflang="es" href="{es_url}"/>',
        f'    <xhtml:link rel="alternate" hreflang="x-default" href="{en_url}"/>',
    ]


def update_sitemap(articles: list[dict], es_articles: list[dict] | None = None) -> None:
    es_slugs = {a["slug"] for a in (es_articles or [])}
    entries = [
        "  <url>",
        f"    <loc>{SITE}/learn/</loc>",
        "    <changefreq>weekly</changefreq>",
        "    <priority>0.9</priority>",
        "  </url>",
    ]
    for a in articles:
        en_url = f"{SITE}/learn/{a['slug']}"
        lines = [
            "  <url>",
            f"    <loc>{en_url}</loc>",
            "    <changefreq>monthly</changefreq>",
            "    <priority>0.7</priority>",
        ]
        if a["slug"] in es_slugs:
            lines.extend(_xhtml_alternates(en_url, f"{SITE}/es/learn/{a['slug']}"))
        lines.append("  </url>")
        entries.extend(lines)
    for a in es_articles or []:
        en_url = f"{SITE}/learn/{a['slug']}"
        es_url = f"{SITE}/es/learn/{a['slug']}"
        entries.extend(
            [
                "  <url>",
                f"    <loc>{es_url}</loc>",
                "    <changefreq>monthly</changefreq>",
                "    <priority>0.7</priority>",
                *_xhtml_alternates(en_url, es_url),
                "  </url>",
            ]
        )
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


def main() -> int:
    articles = load_articles(CONTENT_DIR)
    if len(articles) < 1:
        print("no articles found", file=sys.stderr)
        return 1
    catalog = {a["slug"]: a for a in articles}
    es_articles = load_articles(ES_CONTENT_DIR, catalog) if ES_CONTENT_DIR.is_dir() else []
    es_slugs = {a["slug"] for a in es_articles}

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    # Remove previously generated article HTML (keep content/)
    for old in OUT_DIR.glob("*.html"):
        old.unlink()

    (OUT_DIR / "index.html").write_text(render_hub(articles), encoding="utf-8")
    for a in articles:
        (OUT_DIR / f"{a['slug']}.html").write_text(render_article(a, es_slugs=es_slugs), encoding="utf-8")

    if es_articles:
        ES_OUT_DIR.mkdir(parents=True, exist_ok=True)
        keep = {f"{a['slug']}.html" for a in es_articles}
        for old in ES_OUT_DIR.glob("*.html"):
            if old.name not in keep:
                old.unlink()
        for a in es_articles:
            (ES_OUT_DIR / f"{a['slug']}.html").write_text(
                render_article(a, lang="es", es_slugs=es_slugs),
                encoding="utf-8",
            )

    update_sitemap(articles, es_articles)
    print(f"generated {len(articles)} articles + hub → {OUT_DIR}")
    if es_articles:
        print(f"generated {len(es_articles)} Spanish articles → {ES_OUT_DIR}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
