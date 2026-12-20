#!/usr/bin/env node
// Play build guard (plan B9): the Google Play build must not contain stablecoin
// checkout references or links to the website account / stablecoin pages.
//
//   node scripts/check-play-no-crypto.mjs            # checks android/app/src/main and android/app/src/play
//   node scripts/check-play-no-crypto.mjs <dir>...   # checks other directories (tests)
//
// Fails (exit 1) when a text file contains, case-insensitively, "hel.io",
// "moonpay", "usdc", "usdt" or "stablecoin", or a link to /account or
// /pay-stablecoin. A link is a quoted path ("/account", '/account/') or a URL
// on veritasvpn.cloud that ends in that path. API paths such as
// /api/v1/auth/account and Google Play's store/account pages are not links to
// the website account page and are not flagged. Binary files (images, fonts)
// are skipped. The direct APK source set (android/app/src/direct) is not checked.
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, relative, extname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_DIRS = ["android/app/src/main", "android/app/src/play"];

const BINARY_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ttf", ".otf", ".woff", ".woff2", ".jar", ".keystore", ".so"]);

export const WORD_PATTERNS = [
  { name: "hel.io", re: /hel\.io/i },
  { name: "moonpay", re: /moonpay/i },
  { name: "usdc", re: /usdc/i },
  { name: "usdt", re: /usdt/i },
  { name: "stablecoin", re: /stablecoin/i },
];

export const LINK_PATTERNS = [
  // "/account", '/account/', "/account?x", "/es/account"
  { name: "link to /account", re: /["'`](?:https?:\/\/(?:www\.)?veritasvpn\.cloud)?(?:\/es)?\/account(?:[\/?#"'`])/i },
  { name: "link to /pay-stablecoin", re: /["'`](?:https?:\/\/(?:www\.)?veritasvpn\.cloud)?(?:\/es)?\/pay-stablecoin(?:[\/?#"'`]|$)/i },
  // Unquoted full URL, e.g. in XML text or comments.
  { name: "link to /account", re: /https?:\/\/(?:www\.)?veritasvpn\.cloud(?:\/es)?\/account(?:[\/?#\s<"'`]|$)/i },
  { name: "link to /pay-stablecoin", re: /https?:\/\/(?:www\.)?veritasvpn\.cloud(?:\/es)?\/pay-stablecoin(?:[\/?#\s<"'`]|$)/i },
];

function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (entry.isFile()) out.push(p);
  }
  return out;
}

function isBinary(path, buf) {
  if (BINARY_EXT.has(extname(path).toLowerCase())) return true;
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

/** Returns a list of { file, line, rule } findings. */
export function scanDirs(dirs, root = repoRoot) {
  const findings = [];
  for (const dir of dirs) {
    const abs = join(root, dir);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) {
      findings.push({ file: dir, line: 0, rule: "directory missing" });
      continue;
    }
    for (const file of walk(abs, [])) {
      const buf = readFileSync(file);
      if (isBinary(file, buf)) continue;
      const lines = buf.toString("utf8").split("\n");
      lines.forEach((text, i) => {
        for (const { name, re } of [...WORD_PATTERNS, ...LINK_PATTERNS]) {
          if (re.test(text)) findings.push({ file: relative(root, file), line: i + 1, rule: name });
        }
      });
    }
  }
  return findings;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const dirs = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_DIRS;
  const findings = scanDirs(dirs);
  if (findings.length) {
    for (const f of findings) console.error(`${f.file}:${f.line}: ${f.rule}`);
    console.error(`Play no-crypto guard: ${findings.length} finding(s).`);
    process.exit(1);
  }
  console.log(`Play no-crypto guard: OK (${dirs.join(", ")})`);
}
