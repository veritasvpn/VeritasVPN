import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { snapshotPages, LIGHTHOUSE_PAGES, WIDTHS, NON_DESIGN_PAGES, pagePath } from "./site-pages.mjs";
import { statSync } from "node:fs";

const website = new URL("../website/", import.meta.url);

test("snapshots cover the homepage and every EN and ES check page", () => {
  const pages = snapshotPages();
  const paths = new Set(pages.map((p) => p.path));
  assert.ok(paths.has("/"));
  for (const dir of ["check/", "es/check/"]) {
    for (const name of readdirSync(new URL(dir, website)).filter((n) => n.endsWith(".html"))) {
      const path = "/" + dir + (name === "index.html" ? "" : name.replace(/\.html$/, ""));
      assert.ok(paths.has(path), path + " is missing from the snapshot list");
    }
  }
  assert.equal(new Set(pages.map((p) => p.id)).size, pages.length, "snapshot ids must be unique");
});

test("every English check page has a Spanish twin", () => {
  const en = readdirSync(new URL("check/", website)).filter((n) => n.endsWith(".html")).sort();
  const es = readdirSync(new URL("es/check/", website)).filter((n) => n.endsWith(".html")).sort();
  // Privacy tools (items 11-14) use translated Spanish slugs, as the zero-cost features plan names them.
  const translated = { "strip-photo-metadata.html": "quitar-metadatos-fotos.html", "clean-link.html": "limpiar-enlace.html", "password-generator.html": "generador-contrasenas.html", "travel-setup.html": "preparar-viaje.html" };
  assert.deepEqual(es, en.map((n) => translated[n] || n).sort());
  for (const [enName, esName] of Object.entries(translated)) {
    assert.ok(en.includes(enName), enName);
    assert.ok(es.includes(esName), esName);
  }
});

test("Lighthouse pages exist and widths include phone and desktop", () => {
  for (const p of LIGHTHOUSE_PAGES) {
    const file = p.path === "/" ? "index.html" : p.path.endsWith("/") ? p.path.slice(1) + "index.html" : p.path.slice(1) + ".html";
    assert.ok(existsSync(new URL(file, website)), file);
  }
  assert.ok(WIDTHS.some((w) => w.width <= 400));
  assert.ok(WIDTHS.some((w) => w.width >= 1280));
});

function allHtml(dir = "") {
  const out = [];
  for (const name of readdirSync(new URL(dir || ".", website))) {
    const rel = dir + name;
    if (statSync(new URL(rel, website)).isDirectory()) {
      if (!dir && ["functions", "css", "js", "assets", "downloads"].includes(name)) continue;
      out.push(...allHtml(rel + "/"));
    } else if (name.endsWith(".html")) {
      out.push(rel);
    }
  }
  return out;
}

test("snapshots cover every designed page, in English and Spanish, and skip non-design files", () => {
  const pages = snapshotPages();
  const paths = new Set(pages.map((p) => p.path));
  const designed = allHtml().filter((file) => !NON_DESIGN_PAGES.includes(file));
  assert.ok(designed.length >= 99, "expected about 99 designed pages, found " + designed.length);
  for (const file of designed) assert.ok(paths.has(pagePath(file)), pagePath(file) + " is missing from the snapshot list");
  for (const file of NON_DESIGN_PAGES) {
    assert.ok(existsSync(new URL(file, website)), file + " is listed as a non-design page but does not exist");
    assert.ok(!paths.has(pagePath(file)), pagePath(file) + " is not a designed page and should not be snapshotted");
  }
  for (const path of ["/es/", "/es/learn/", "/learn/", "/404", "/status", "/downloads", "/privacy", "/anonymous-vpn", "/es/comparar/"]) {
    assert.ok(paths.has(path), path + " is missing from the snapshot list");
  }
  assert.equal(new Set(pages.map((p) => p.id)).size, pages.length, "snapshot ids must be unique");
  // Ids used by earlier snapshot sets stay the same, so older snapshots remain comparable.
  const byId = new Map(pages.map((p) => [p.id, p.path]));
  assert.equal(byId.get("home"), "/");
  assert.equal(byId.get("account-es"), "/account/");
  assert.equal(byId.get("terms-es"), "/es/terms");
  assert.equal(byId.get("check-index"), "/check/");
});

test("Lighthouse also measures a Learn article, a legal page and downloads", () => {
  const paths = new Set(LIGHTHOUSE_PAGES.map((p) => p.path));
  for (const path of ["/learn/what-is-dns", "/privacy", "/downloads"]) assert.ok(paths.has(path), path);
  assert.equal(new Set(LIGHTHOUSE_PAGES.map((p) => p.id)).size, LIGHTHOUSE_PAGES.length);
});

test("snapshots cover every Spanish page added in PRs 2, 3, 4 and 7", () => {
  const paths = new Set(snapshotPages().map((p) => p.path));
  const added = [
    // PR 2: legacy utility and billing pages
    "/es/status", "/es/verify-email", "/es/reset-password",
    "/es/billing/success", "/es/billing/cancel", "/es/billing/app-return",
    // PR 3: downloads and install pages
    "/es/downloads", "/es/install/android", "/es/install/linux", "/es/install/windows",
    "/es/install/macos", "/es/install/chrome",
    // PR 4: Spanish Learn articles
    "/es/learn/como-elegir-una-vpn", "/es/learn/es-seguro-el-wifi-publico", "/es/learn/por-que-importa-la-ubicacion-del-servidor-vpn",
    "/es/learn/puede-tu-proveedor-ver-el-trafico-vpn", "/es/learn/puede-una-vpn-ver-tu-historial", "/es/learn/que-es-dns-protegido",
    "/es/learn/que-es-el-tunel-dividido", "/es/learn/que-es-una-fuga-webrtc", "/es/learn/vpn-vs-proxy", "/es/learn/what-can-wifi-owner-see",
    // PR 7: legal, support and contact pages
    "/es/privacy", "/es/transparency", "/es/cookies", "/es/support", "/es/contact",
  ];
  for (const path of added) assert.ok(paths.has(path), path + " is missing from the snapshot list");
  // Every Spanish HTML file that is a designed page is covered.
  const es = allHtml().filter((file) => file.startsWith("es/") && !NON_DESIGN_PAGES.includes(file));
  assert.equal(es.length, 67, "expected 67 Spanish pages (66 + 1 free VPN comparison page), found " + es.length);
  for (const file of es) assert.ok(paths.has(pagePath(file)), pagePath(file) + " is missing from the snapshot list");
});

test("Spanish pages link to the Spanish downloads, status, legal, support and contact pages", () => {
  const english = /^\/(downloads|status|privacy|terms|transparency|cookies|support|contact|pay-stablecoin|install\/[a-z]+)(#[^"]*)?$/;
  const offenders = [];
  for (const file of allHtml().filter((f) => f.startsWith("es/"))) {
    const html = readFileSync(new URL(file, website), "utf8");
    for (const m of html.matchAll(/<a\b[^>]*>/g)) {
      const tag = m[0];
      const href = /href="([^"]*)"/.exec(tag);
      if (!href || !english.test(href[1])) continue;
      // The EN side of a language switch, and links labelled as English, keep pointing to English.
      if (/hreflang="en"|lang="en"/.test(tag)) continue;
      offenders.push(file + " -> " + href[1]);
    }
  }
  assert.deepEqual(offenders, []);
});
