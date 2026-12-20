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
export function snapshotPages() {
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
];

/** Viewport widths used for snapshots: phone, tablet, desktop. */
export const WIDTHS = [
  { id: "phone", width: 390, height: 844 },
  { id: "tablet", width: 768, height: 1024 },
  { id: "desktop", width: 1440, height: 900 },
];
