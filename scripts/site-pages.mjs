// Shared page list for the website safety-net scripts (snapshots, Lighthouse).
// Derived from the files on disk so a new check page is picked up automatically.
import { readdirSync } from "node:fs";

const website = new URL("../website/", import.meta.url);

function checkPages(dir, prefix) {
  return readdirSync(new URL(dir, website))
    .filter((name) => name.endsWith(".html"))
    .sort((a, b) => (a === "index.html" ? -1 : b === "index.html" ? 1 : a.localeCompare(b)))
    .map((name) => {
      const slug = name === "index.html" ? "" : name.replace(/\.html$/, "");
      return { id: (prefix + (slug || "index")).replace(/\//g, "-"), path: "/" + dir + slug };
    });
}

/** Pages covered by visual snapshots: the homepage plus every English and Spanish check page,
 *  and (plan v2 B2c) the signed-out account page in English and in Spanish. */
function coreSnapshotPages() {
  return [
    { id: "home", path: "/" },
    // The saved language choice (localStorage veritas-lang) picks the account language.
    { id: "account-en", path: "/account/", lang: "en" },
    { id: "account-es", path: "/account/", lang: "es" },
    { id: "terms-en", path: "/terms" },
    { id: "terms-es", path: "/es/terms" },
    ...checkPages("check/", "check/"),
    ...checkPages("es/check/", "es/check/"),
  ];
}

/** HTML files that are not designed pages: redirect stubs, the Turnstile pages embedded by
 *  the apps, and the Search Console verification file. They are left out of snapshots. */
export const NON_DESIGN_PAGES = [
  "downloads-v2.html",
  "install/index.html",
  "install/windows-v2.html",
  "turnstile-mobile.html",
  "turnstile-mobile-v2.html",
  "googleac84ed7d76983bca.html",
];

// Top-level folders under website/ that hold no pages.
const NON_PAGE_DIRS = ["functions", "css", "js", "assets", "downloads"];

function htmlFiles(dir = "") {
  const out = [];
  for (const entry of readdirSync(new URL(dir || ".", website), { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!dir && NON_PAGE_DIRS.includes(entry.name)) continue;
      out.push(...htmlFiles(dir + entry.name + "/"));
    } else if (entry.name.endsWith(".html")) {
      out.push(dir + entry.name);
    }
  }
  return out.sort();
}

/** Public path Cloudflare Pages serves a website HTML file at. */
export function pagePath(file) {
  if (file === "index.html") return "/";
  if (file.endsWith("/index.html")) return "/" + file.slice(0, -"index.html".length);
  return "/" + file.replace(/\.html$/, "");
}

/** Every designed page (about 99 files), derived from the files on disk. The entries that
 *  earlier snapshot sets already used keep their ids, so older snapshots stay comparable.
 *  /account/ is shot twice, once in English and once in Spanish. */
export function designedPages() {
  const base = coreSnapshotPages();
  const seen = new Set(base.map((p) => p.path));
  const extra = htmlFiles()
    .filter((file) => !NON_DESIGN_PAGES.includes(file))
    .map((file) => ({ file, path: pagePath(file) }))
    .filter(({ path }) => !seen.has(path))
    .map(({ file, path }) => ({ id: file.replace(/\.html$/, "").replace(/\/index$/, "").replace(/\//g, "-"), path }));
  return [...base, ...extra];
}

/** Pages covered by visual snapshots: every designed page (see designedPages). */
export function snapshotPages() {
  return designedPages();
}

/** Pages measured by Lighthouse (the plan's baseline set). */
export const LIGHTHOUSE_PAGES = [
  { id: "home", path: "/" },
  { id: "check-index", path: "/check/" },
  { id: "check-ip", path: "/check/ip" },
  { id: "check-breach", path: "/check/breach" },
  // Plan v2 A2: the new history pages (EN and ES).
  { id: "check-history", path: "/check/history" },
  { id: "es-check-history", path: "/es/check/history" },
  // Plan v2 A3b: the new site tracker check pages (EN and ES).
  { id: "check-site", path: "/check/site" },
  { id: "es-check-site", path: "/es/check/site" },
  // Old-pages rework PR 1: page types the later redesign PRs change.
  { id: "learn-what-is-dns", path: "/learn/what-is-dns" },
  { id: "privacy", path: "/privacy" },
  { id: "downloads", path: "/downloads" },
];

/** Viewport widths used for snapshots: phone, tablet, desktop. */
export const WIDTHS = [
  { id: "phone", width: 390, height: 844 },
  { id: "tablet", width: 768, height: 1024 },
  { id: "desktop", width: 1440, height: 900 },
];
