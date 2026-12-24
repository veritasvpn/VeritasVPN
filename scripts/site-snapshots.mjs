#!/usr/bin/env node
// Visual snapshots of every designed website page (EN and ES), for before/after
// review of website changes. Local tool only: it is not part of CI or the deploy.
//
//   node scripts/site-snapshots.mjs --base http://127.0.0.1:8788 --label after
//   node scripts/site-snapshots.mjs --compare site-snapshots/before site-snapshots/after
//
// Output goes to site-snapshots/<label>/ (git-ignored, outside website/ so it is never deployed).
// By default every request that leaves the page's own origin, and every /api/ call, is blocked.
// That keeps shots repeatable and keeps real IP addresses out of screenshots; pages then show
// their ready or "unavailable" states. Use --network live to let the real checks run.
// Each page is shot at 390, 768 and 1440 px, once with normal motion and once with
// prefers-reduced-motion: reduce.
import { mkdirSync, readdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve, basename } from "node:path";
import { snapshotPages, WIDTHS } from "./site-pages.mjs";

function args(argv) {
  const out = { base: "http://127.0.0.1:8788", label: "snapshot", network: "blocked", motion: "both", only: "", out: "site-snapshots", compare: null, settle: 1800 };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, "");
    if (key === "compare") { out.compare = [argv[++i], argv[++i]]; continue; }
    if (key === "help") { out.help = true; continue; }
    if (!(key in out)) throw new Error("Unknown option --" + key);
    out[key] = key === "settle" ? Number(argv[++i]) : argv[++i];
  }
  return out;
}

function loadPlaywright() {
  const bases = [process.env.PLAYWRIGHT_DIR, new URL("../clients/desktop/", import.meta.url).pathname, process.cwd()].filter(Boolean);
  for (const base of bases) {
    const req = createRequire(join(resolve(base), "package.json"));
    for (const name of ["playwright", "playwright-core"]) {
      try { return req(name); } catch { /* try the next one */ }
    }
  }
  throw new Error("Playwright not found. Run npm ci in clients/desktop, or set PLAYWRIGHT_DIR to a folder with playwright-core installed.");
}

async function launch(pw) {
  const executablePath = process.env.CHROME_PATH || undefined;
  return pw.chromium.launch({ executablePath, args: ["--no-sandbox"] });
}

async function shoot(opts) {
  const pw = loadPlaywright();
  const browser = await launch(pw);
  const base = new URL(opts.base);
  const dir = join(opts.out, opts.label);
  mkdirSync(dir, { recursive: true });
  const motions = opts.motion === "both" ? ["motion", "reduced"] : [opts.motion];
  const pages = snapshotPages().filter((p) => !opts.only || opts.only.split(",").includes(p.id));
  const manifest = { base: base.origin, label: opts.label, network: opts.network, takenAt: new Date().toISOString(), shots: [] };
  for (const motion of motions) {
    for (const size of WIDTHS) {
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        deviceScaleFactor: 1,
        reducedMotion: motion === "reduced" ? "reduce" : "no-preference",
        isMobile: size.width < 600,
        hasTouch: size.width < 600,
        serviceWorkers: "block",
      });
      if (opts.network === "blocked") {
        await context.route("**/*", (route) => {
          const url = new URL(route.request().url());
          if (url.origin !== base.origin || url.pathname.startsWith("/api/")) return route.abort();
          return route.continue();
        });
      }
      for (const page of pages) {
        const tab = await context.newPage();
        const file = page.id + "--" + size.id + "--" + motion + ".png";
        let note = "";
        try {
          await tab.goto(new URL(page.path, base).href, { waitUntil: "load", timeout: 30000 });
          await tab.waitForTimeout(opts.settle);
          if (page.lang) {
            // Save the language choice, then reload so the page renders in it.
            await tab.evaluate((lang) => localStorage.setItem("veritas-lang", lang), page.lang);
            await tab.reload({ waitUntil: "load", timeout: 30000 });
            await tab.waitForTimeout(opts.settle);
          }
          await tab.screenshot({ path: join(dir, file), fullPage: true });
        } catch (err) {
          note = String(err && err.message ? err.message : err).split("\n")[0];
        }
        manifest.shots.push({ page: page.id, path: page.path, width: size.width, motion, file: note ? null : file, note: note || undefined });
        await tab.close();
      }
      await context.close();
    }
  }
  await browser.close();
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  const failed = manifest.shots.filter((s) => !s.file);
  console.log("Saved " + (manifest.shots.length - failed.length) + " screenshots to " + dir + (failed.length ? " (" + failed.length + " failed, see manifest.json)" : ""));
  return failed.length ? 1 : 0;
}

// Pixel comparison runs inside the browser (canvas), so it needs no extra npm packages.
async function compare([beforeDir, afterDir], opts) {
  const pw = loadPlaywright();
  const browser = await launch(pw);
  const tab = await browser.newPage();
  const files = readdirSync(afterDir).filter((f) => f.endsWith(".png")).sort();
  const rows = [];
  for (const file of files) {
    const before = join(beforeDir, file);
    if (!existsSync(before)) { rows.push({ file, changed: null, note: "new" }); continue; }
    const a = "data:image/png;base64," + readFileSync(before).toString("base64");
    const b = "data:image/png;base64," + readFileSync(join(afterDir, file)).toString("base64");
    const result = await tab.evaluate(async ([srcA, srcB]) => {
      const load = (src) => new Promise((ok, bad) => { const img = new Image(); img.onload = () => ok(img); img.onerror = bad; img.src = src; });
      const [ia, ib] = await Promise.all([load(srcA), load(srcB)]);
      const w = Math.max(ia.width, ib.width), h = Math.max(ia.height, ib.height);
      const draw = (img) => { const c = new OffscreenCanvas(w, h); const x = c.getContext("2d"); x.drawImage(img, 0, 0); return x.getImageData(0, 0, w, h).data; };
      const da = draw(ia), db = draw(ib);
      let diff = 0;
      for (let i = 0; i < da.length; i += 4) {
        if (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) > 48) diff++;
      }
      return { changed: diff / (w * h), sizeChanged: ia.width !== ib.width || ia.height !== ib.height };
    }, [a, b]);
    rows.push({ file, ...result });
  }
  await browser.close();
  const changed = rows.filter((r) => r.changed === null || r.changed > 0.001 || r.sizeChanged);
  const report = join(opts.out, "compare-" + basename(beforeDir) + "-vs-" + basename(afterDir) + ".html");
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const html = "<!doctype html><meta charset=utf-8><title>Snapshot compare</title><body bgcolor=#111 text=#eee><h1>" + changed.length + " of " + rows.length + " screenshots changed</h1>" +
    changed.map((r) => "<h2>" + esc(r.file) + " (" + (r.changed === null ? "new" : (r.changed * 100).toFixed(2) + "% pixels" + (r.sizeChanged ? ", size changed" : "")) + ")</h2><table><tr><td valign=top><img width=480 src=\"" + esc(resolve(beforeDir, r.file)) + "\"><td valign=top><img width=480 src=\"" + esc(resolve(afterDir, r.file)) + "\"></table>").join("") + "</body>";
  writeFileSync(report, html);
  console.log(changed.length + " of " + rows.length + " screenshots changed. Report: " + report);
  for (const r of changed) console.log("  " + r.file + "  " + (r.changed === null ? "new" : (r.changed * 100).toFixed(2) + "%"));
  return 0;
}

const opts = args(process.argv.slice(2));
if (opts.help) {
  console.log(readFileSync(new URL(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).join("\n"));
  process.exit(0);
}
process.exit(opts.compare ? await compare(opts.compare, opts) : await shoot(opts));
