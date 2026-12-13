#!/usr/bin/env node
// Lighthouse (mobile) for the plan's baseline pages, checked against the website budgets.
// Local tool only: not part of CI or the deploy.
//
//   node scripts/site-lighthouse.mjs                                  # live site, report only
//   node scripts/site-lighthouse.mjs --base http://127.0.0.1:8788 --out /tmp/lh.json
//   node scripts/site-lighthouse.mjs --compare docs/website-rework/lighthouse-baseline-2026-12-13.json
//   node scripts/site-lighthouse.mjs --strict                         # exit 1 when a budget is missed
//
// Needs Chrome (set CHROME_PATH if it is not found) and network access for npx.
// Lighthouse is pinned so numbers stay comparable between runs.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIGHTHOUSE_PAGES } from "./site-pages.mjs";

const LIGHTHOUSE = "lighthouse@12.8.2";
const budgets = JSON.parse(readFileSync(new URL("../docs/website-rework/budgets.json", import.meta.url), "utf8"));

const opts = { base: "https://veritasvpn.cloud", out: "", compare: "", strict: false, runs: 1 };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const key = argv[i].replace(/^--/, "");
  if (key === "strict") opts.strict = true;
  else if (key in opts) opts[key] = key === "runs" ? Number(argv[++i]) : argv[++i];
  else throw new Error("Unknown option --" + key);
}

function kb(bytes) { return Math.round(bytes / 1024); }

function summarize(report) {
  const a = report.audits;
  const items = (a["resource-summary"] && a["resource-summary"].details && a["resource-summary"].details.items) || [];
  const bytes = Object.fromEntries(items.map((i) => [i.resourceType, i.transferSize]));
  const thirdParty = bytes["third-party"] || 0;
  return {
    performance: Math.round(report.categories.performance.score * 100),
    accessibility: Math.round(report.categories.accessibility.score * 100),
    lcpMs: Math.round(a["largest-contentful-paint"].numericValue),
    cls: Number(a["cumulative-layout-shift"].numericValue.toFixed(3)),
    tbtMs: Math.round(a["total-blocking-time"].numericValue),
    totalKB: kb(bytes.total || 0),
    firstPartyKB: kb((bytes.total || 0) - thirdParty),
    fontKB: kb(bytes.font || 0),
    scriptKB: kb(bytes.script || 0),
    cssKB: kb(bytes.stylesheet || 0),
  };
}

// Lighthouse sometimes fails to record a trace (e.g. NO_NAVSTART); retry once.
function run(url) {
  try {
    return runOnce(url);
  } catch (err) {
    console.error("Lighthouse failed for " + url + ", retrying once.");
    return runOnce(url);
  }
}

function runOnce(url) {
  const dir = mkdtempSync(join(tmpdir(), "site-lh-"));
  const out = join(dir, "report.json");
  try {
    execFileSync("npx", ["-y", LIGHTHOUSE, url, "--quiet", "--only-categories=performance,accessibility",
      "--chrome-flags=--headless=new --no-sandbox", "--output=json", "--output-path=" + out], { stdio: ["ignore", "ignore", "inherit"] });
    return summarize(JSON.parse(readFileSync(out, "utf8")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function median(values) { const s = [...values].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }

// A budget entry is { max } or { min } per metric; "default" applies to pages without their own entry.
function check(id, m) {
  const b = { ...budgets.pages.default, ...(budgets.pages[id] || {}) };
  const misses = [];
  for (const [metric, rule] of Object.entries(b)) {
    if (!(metric in m)) continue;
    if (rule.max !== undefined && m[metric] > rule.max) misses.push(metric + " " + m[metric] + " > " + rule.max);
    if (rule.min !== undefined && m[metric] < rule.min) misses.push(metric + " " + m[metric] + " < " + rule.min);
  }
  return misses;
}

const result = { lighthouse: LIGHTHOUSE, formFactor: "mobile", base: opts.base, measuredAt: new Date().toISOString(), runs: opts.runs, pages: {} };
let missed = 0;
for (const page of LIGHTHOUSE_PAGES) {
  const url = new URL(page.path, opts.base).href;
  const samples = Array.from({ length: opts.runs }, () => run(url));
  const m = Object.fromEntries(Object.keys(samples[0]).map((k) => [k, median(samples.map((s) => s[k]))]));
  const misses = check(page.id, m);
  missed += misses.length;
  result.pages[page.id] = { path: page.path, ...m, budgetMisses: misses };
}

const previous = opts.compare ? JSON.parse(readFileSync(opts.compare, "utf8")) : null;
const cols = ["performance", "accessibility", "lcpMs", "cls", "tbtMs", "totalKB", "firstPartyKB", "fontKB"];
console.log(["page", ...cols].join("\t"));
for (const [id, m] of Object.entries(result.pages)) {
  const was = previous && previous.pages[id];
  console.log([id, ...cols.map((c) => (was && was[c] !== undefined ? was[c] + "→" : "") + m[c])].join("\t"));
  for (const miss of m.budgetMisses) console.log("  over budget: " + miss);
}
if (opts.out) writeFileSync(opts.out, JSON.stringify(result, null, 2) + "\n");
console.log(missed ? missed + " budget miss(es)." : "All budgets met.");
process.exit(opts.strict && missed ? 1 : 0);
