// Shared premium kit (old-pages rework PR 1): website/css/premium-pages.css and
// website/js/premium-pages.js. The kit is opt-in, first-party, and gated by the motion tiers.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { activeSectionIndex, progressRatio, stepsProgress, tiltAngles } from "./premium-pages.js";

const website = new URL("../", import.meta.url);
const css = readFileSync(new URL("css/premium-pages.css", website), "utf8");
const js = readFileSync(new URL("js/premium-pages.js", website), "utf8");

function walk(dir, ext) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = dir + "/" + name;
    if (statSync(path).isDirectory()) out.push(...walk(path, ext));
    else if (name.endsWith(ext)) out.push(path);
  }
  return out;
}

test("kit helpers compute progress, tilt, active section and step progress", () => {
  assert.equal(progressRatio(0, 3000, 1000), 0);
  assert.equal(progressRatio(1000, 3000, 1000), 0.5);
  assert.equal(progressRatio(5000, 3000, 1000), 1);
  assert.equal(progressRatio(10, 800, 1000), 0);
  assert.deepEqual(tiltAngles(50, 50, 100, 100), { x: -0, y: 0 });
  const corner = tiltAngles(100, 0, 100, 100);
  assert.equal(corner.x, 4);
  assert.equal(corner.y, 4);
  const outside = tiltAngles(-500, 900, 100, 100);
  assert.ok(Math.abs(outside.x) <= 4 && Math.abs(outside.y) <= 4);
  assert.deepEqual(tiltAngles(10, 10, 0, 0), { x: 0, y: 0 });
  assert.equal(activeSectionIndex([300, 600], 200), 0);
  assert.equal(activeSectionIndex([-50, 150, 900], 200), 1);
  assert.equal(activeSectionIndex([-900, -400, -10], 200), 2);
  assert.equal(stepsProgress(0, 3), 0);
  assert.equal(stepsProgress(3, 3), 1);
  assert.equal(stepsProgress(1, 0), 1);
});

test("kit CSS only styles opt-in pp- hooks, so existing pages cannot change", () => {
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rootBlock = noComments.match(/:root\s*\{([^}]*)\}/);
  for (const decl of rootBlock[1].matchAll(/([\w-]+)\s*:/g)) assert.match(decl[1], /^--pp-/, ":root may only define --pp-* properties");
  const selectors = [];
  // Collect selector lists: text before "{" that is not an at-rule prelude body.
  const re = /([^{}]+)\{/g;
  let m;
  while ((m = re.exec(noComments))) {
    const sel = m[1].trim();
    if (!sel || sel.startsWith("@") || /^(from|to|\d+%)/.test(sel)) continue;
    // Split on commas that are not inside :is(...) / :not(...) / :has(...).
    let depth = 0, cur = "";
    const parts = [];
    for (const ch of sel) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) { parts.push(cur); cur = ""; } else cur += ch;
    }
    parts.push(cur);
    selectors.push(...parts.map((s) => s.trim()).filter(Boolean));
  }
  assert.ok(selectors.length > 40, "expected the kit selectors, found " + selectors.length);
  for (const sel of selectors) {
    if (sel === ":root") continue; // only defines --pp-* custom properties
    // PR 3 adds dl- hooks, used only by the downloads and install pages (checked below).
    assert.match(sel, /\.pp-|\[data-pp-|\.dl-/, "kit selector is not opt-in: " + sel);
  }
});

test("every kit animation is switched off for reduced motion and gated on html.motion-ok", () => {
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  // Each rule that starts an animation names html.motion-ok (or is the progress bar, which follows scrolling).
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  const animated = [];
  while ((m = ruleRe.exec(noComments))) {
    const sel = m[1].trim();
    if (/^(from|to|\d+%)/.test(sel) || sel.startsWith("@")) continue;
    if (/(^|;|\s)animation(-name)?\s*:/.test(m[2]) && !/animation:\s*none/.test(m[2]) && !/animation-play-state/.test(m[2])) animated.push(sel);
  }
  assert.ok(animated.length >= 8, "expected animated kit rules, found " + animated.length);
  for (const sel of animated) {
    if (sel.includes(".pp-progress")) continue;
    assert.ok(sel.includes("html.motion-ok"), "animation not gated on html.motion-ok: " + sel);
  }
  const reduced = noComments.slice(noComments.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.ok(reduced.length > 0, "missing prefers-reduced-motion block");
  const keyframes = [...noComments.matchAll(/@keyframes\s+([\w-]+)/g)].map((k) => k[1]).filter((k) => k !== "pp-progress");
  for (const name of [".pp-aurora", ".pp-sheen", ".pp-border", ".pp-pulse", ".pp-404-orbit", ".pp-404-code", ".pp-hero-in"]) {
    assert.ok(reduced.includes(name), name + " is not reset under prefers-reduced-motion");
  }
  assert.ok(keyframes.length >= 8);
  assert.match(noComments, /html\.motion-lite[^{]*\.pp-aurora|html\.motion-lite\)[^{]*\.pp-aurora/, "lite tier does not pause the aurora");
});

test("kit animates only compositor-friendly properties", () => {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const allowed = new Set(["transform", "opacity", "stroke-dashoffset", "background-position", "--pp-angle"]);
  let blocks = 0;
  for (const m of bare.matchAll(/@keyframes\s+[\w-]+\s*\{/g)) {
    // Take the balanced block that follows the @keyframes prelude.
    let depth = 1, i = m.index + m[0].length;
    const from = i;
    while (i < bare.length && depth > 0) {
      if (bare[i] === "{") depth++;
      if (bare[i] === "}") depth--;
      i++;
    }
    blocks++;
    const body = bare.slice(from, i - 1).replace(/[\w-]+\s*\{/g, "{");
    for (const decl of body.matchAll(/([-\w]+)\s*:/g)) {
      assert.ok(allowed.has(decl[1]), m[0] + " animates " + decl[1]);
    }
  }
  assert.ok(blocks >= 8, "expected kit keyframes, found " + blocks);
});

test("kit is first-party, uses no inline styles, and stays small", () => {
  for (const [name, text] of [["css", css], ["js", js]]) {
    assert.doesNotMatch(text, /https?:\/\/(?!www\.w3\.org)/, name + " references an external URL");
    assert.doesNotMatch(text, /@import/, name + " imports another stylesheet");
  }
  assert.doesNotMatch(js, /\.style\.(?!setProperty|removeProperty)[a-zA-Z]+\s*=/, "JS assigns element.style directly");
  assert.doesNotMatch(js, /setAttribute\(\s*["']style["']/);
  assert.doesNotMatch(js, /cssText/);
  const cssGz = gzipSync(css).length;
  const jsGz = gzipSync(js).length;
  assert.ok(cssGz <= 15 * 1024, "premium-pages.css is " + cssGz + " bytes gzipped (limit 15 KB)");
  assert.ok(jsGz <= 6 * 1024, "premium-pages.js is " + jsGz + " bytes gzipped (limit 6 KB)");
});

test("only the PR 2 and PR 3 pages load the kit, and each loads both kit files; CSP is unchanged", () => {
  const users = walk(website.pathname, ".html").filter((p) => /premium-pages\.(css|js)/.test(readFileSync(p, "utf8"))).map((p) => p.slice(website.pathname.length).replace(/^\//, "")).sort();
  const expected = [
    "404.html", "status.html", "verify-email.html", "reset-password.html",
    "billing/success.html", "billing/cancel.html", "billing/app-return.html",
    "es/status.html", "es/verify-email.html", "es/reset-password.html",
    "es/billing/success.html", "es/billing/cancel.html", "es/billing/app-return.html",
    "downloads.html", "install/android.html", "install/linux.html", "install/windows.html",
    "install/macos.html", "install/chrome.html",
    "es/downloads.html", "es/install/android.html", "es/install/linux.html", "es/install/windows.html",
    "es/install/macos.html", "es/install/chrome.html",
  ].sort();
  assert.deepEqual(users, expected, "PR 2 and PR 3 opt in the legacy, billing, downloads and install pages, EN + ES");
  for (const rel of users) {
    const html = readFileSync(new URL(rel, website), "utf8");
    assert.match(html, /\/css\/premium-pages\.css/, rel + " loads premium-pages.css");
    assert.match(html, /\/js\/premium-pages\.js/, rel + " loads premium-pages.js");
    assert.match(html, /\/css\/motion\.css/, rel + " loads motion.css before the kit");
  }
  const headers = readFileSync(new URL("_headers", website), "utf8");
  assert.match(headers, /style-src 'self';/);
  assert.doesNotMatch(headers, /unsafe-inline/);
});

test("PR 3 dl- hooks appear only on the downloads and install pages", () => {
  const allowed = new Set([
    "downloads.html", "install/android.html", "install/linux.html", "install/windows.html",
    "install/macos.html", "install/chrome.html",
    "es/downloads.html", "es/install/android.html", "es/install/linux.html", "es/install/windows.html",
    "es/install/macos.html", "es/install/chrome.html",
  ]);
  for (const p of walk(website.pathname, ".html")) {
    const rel = p.slice(website.pathname.length).replace(/^\//, "");
    if (allowed.has(rel)) continue;
    const html = readFileSync(p, "utf8");
    assert.doesNotMatch(html, /class="[^"]*\bdl-/, rel + " must not use the PR 3 dl- hooks");
  }
});
