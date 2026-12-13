import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import test from "node:test";
import { snapshotPages, LIGHTHOUSE_PAGES, WIDTHS } from "./site-pages.mjs";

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
