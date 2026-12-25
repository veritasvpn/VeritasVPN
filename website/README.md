
<!-- deployment verification: 2026-08-13T00:36:36Z -->

## Visual rework (December 2026): how the site is put together now

- **Styles.** `css/style-typography1.css` is the shared site stylesheet (home, Learn, legal, downloads).
  The check pages load `css/check-shell1.css` instead: the part of the shared stylesheet they use.
  It is generated from `style-typography1.css`, so when that file changes, regenerate it (keep only rules whose
  classes appear on the check pages or their scripts) or the check pages drift.
  `css/check-hub.css` styles /check and /es/check. `css/check-tool.css` is the shared tool-page template;
  `check-tool6.css` (VPN, Wi-Fi, Browser), `check-tool7.css` (breach, phishing) and `check-tool8.css` (report)
  add per-tool pieces. `css/motion.css` holds motion tokens, page transitions and reveal hooks.
  `css/home-sections.css` holds the homepage section motion.
- **Fonts.** One variable Inter file (`assets/fonts/inter-var-latin-v1.woff2`, weights 400 to 800) plus the
  Space Grotesk subsets. Each `@font-face` keeps a single weight so text renders exactly as before.
- **Logo.** The navbar and footer use `assets/logo-mark-v2.webp`. The deploy rebuilds the navbar from
  `scripts/site_nav.py`, so change the logo there as well as in the HTML.
- **Motion tiers.** `/js/motion.js` sets `motion-ok`, `motion-lite` or `motion-reduced` on `<html>`.
  New motion goes behind `html.motion-ok`; loops pause off-screen and in the lite tier.
  `?motion=full|lite|reduced` forces a tier for testing.
- **Cache.** CSS and JS are cached for 5 minutes, so changed files get a new `?v=` value.
- **Checks and budgets.** See `docs/website-rework/README.md`.
- **Spanish links.** Spanish pages (`/es/...`) link their navbar, footer and body to the Spanish pages
  (`/es/downloads`, `/es/status`, `/es/privacy`, `/es/terms`, `/es/transparency`, `/es/cookies`, `/es/support`,
  `/es/contact`, `/es/pay-stablecoin`, `/es/install/*`) and to the Spanish homepage (`/es/`, `/es/#pricing`).
  Only the EN side of a language switch, the footer "English" link and links labelled "Terms (English)" point to
  English pages. The Spanish navbar and footer come from `scripts/site_nav.py`, and the Spanish Learn pages from
  `scripts/build-learn.py`, so change those too. `scripts/site-pages.test.mjs` checks this.
- **Removed.** The unused `css/account-action.css` and `css/status.css` were deleted in the final consistency pass.
