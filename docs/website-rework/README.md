# Website rework: safety net

Tools for the veritasvpn.cloud visual rework (premium /check pages and new animations).
They run on a developer machine. They are not part of CI or the Cloudflare Pages deploy, and they add no
dependency to the website itself.

## Local preview

```sh
cd website
npx -y wrangler@4.31.0 pages dev . --port 8788 --ip 127.0.0.1
```

This serves the static site, `_headers` and the Pages Functions locally. The functions have no production
secrets here, so the check tools show their "unavailable" message instead of a result. Use it for visuals,
and confirm the tools on the live site after a merge.

## Visual snapshots

Covers every designed page, English and Spanish (127 entries, with /account/ shot once in each language), at 390, 768 and 1440 px,
each with normal motion and with `prefers-reduced-motion: reduce` (114 full-page screenshots).

```sh
# Playwright: npm ci in clients/desktop, or point PLAYWRIGHT_DIR at a folder with playwright-core.
# CHROME_PATH can point at an installed Chrome instead of a Playwright download.
node scripts/site-snapshots.mjs --base https://veritasvpn.cloud --label before
node scripts/site-snapshots.mjs --base http://127.0.0.1:8788 --label after
node scripts/site-snapshots.mjs --compare site-snapshots/before site-snapshots/after
```

- Screenshots go to `site-snapshots/<label>/` (git-ignored) with a `manifest.json`.
- By default every off-origin request and every `/api/` call is blocked. That makes shots repeatable and
  keeps real IP addresses out of screenshots that get shared in PRs. `--network live` lets real checks run.
  Never post live-network shots publicly without masking the IP.
- `--compare` reports which screenshots changed (pixel share) and writes a side-by-side HTML page.
- `--only home,check-index` limits pages; `--motion reduced` limits the motion mode.

## Lighthouse and budgets

```sh
node scripts/site-lighthouse.mjs --runs 3 --out /tmp/lh.json
node scripts/site-lighthouse.mjs --compare docs/website-rework/lighthouse-baseline-2026-12-13.json
```

- Mobile Lighthouse 12.8.2 on home, /check/, /check/ip and /check/breach (median of `--runs`).
- Budgets live in `budgets.json` (from the plan): LCP 2.5 s home / 2.0 s check pages, CLS 0.02,
  blocking time 100 ms, fonts 200 KB, first-party weight 600 KB home / 350 KB check pages, speed score
  90 home / 95 check, accessibility 98.
- `lighthouse-baseline-2026-12-13.json` is the starting point measured against the live site before any
  rework change. Several budgets are missed today on purpose: the next PRs exist to meet them.
  `--strict` exits 1 on a miss, for use once the budgets are met.
- Numbers depend on the machine and network, so compare runs from the same machine.

## Pull request checklist (every rework PR)

1. CI green.
2. Before/after snapshots at phone and desktop, English and Spanish, motion and reduced motion.
3. Lighthouse compared with the baseline; no budget gets worse.
4. After merge: IP, DNS, VPN leak, Wi-Fi, Browser and Report return results on the live site; Email breach and
   Phishing link are checked by hand because of the Turnstile human check.
5. Keyboard pass, reduced motion on, no Content-Security-Policy errors in the console.
