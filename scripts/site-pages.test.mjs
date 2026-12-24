import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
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
  assert.deepEqual(es, en);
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
