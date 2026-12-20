import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { scanDirs } from "./check-play-no-crypto.mjs";

const script = fileURLToPath(new URL("./check-play-no-crypto.mjs", import.meta.url));
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "play-guard-"));
  for (const [rel, text] of Object.entries(files)) {
    const p = join(root, rel);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, text);
  }
  return root;
}

test("the real Play source sets (main and play) pass the guard", () => {
  assert.deepEqual(scanDirs(["android/app/src/main", "android/app/src/play"]), []);
  const r = spawnSync(process.execPath, [script], { cwd: repoRoot, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /OK/);
});

test("each banned word fails, case-insensitively, in main or play", () => {
  for (const word of ["hel.io", "MoonPay", "USDC", "usdt", "Stablecoin", "APP.HEL.IO"]) {
    const root = fixture({ "main/java/A.kt": "val x = 1\nval y = \"" + word + "\"\n", "play/java/B.kt": "ok\n" });
    try {
      const f = scanDirs(["main", "play"], root);
      assert.equal(f.length, 1, word);
      assert.equal(f[0].line, 2, word);
      const r = spawnSync(process.execPath, [script, join(root, "main"), join(root, "play")], { encoding: "utf8" });
      assert.equal(r.status, 1, word);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("links to /account or /pay-stablecoin fail", () => {
  const links = [
    'open("https://veritasvpn.cloud/account/")',
    "open('/account')",
    'href="/account?lang=es"',
    "https://www.veritasvpn.cloud/es/account/",
    'open("/es/pay-stablecoin")',
    "see https://veritasvpn.cloud/pay-stablecoin for details",
  ];
  for (const line of links) {
    const root = fixture({ "play/res/x.xml": line + "\n" });
    try {
      assert.ok(scanDirs(["play"], root).length >= 1, line);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("API paths and Google Play account pages are not flagged", () => {
  const ok = [
    'ApiClient.delete("/api/v1/auth/account", payload, token)',
    'Uri.parse("https://play.google.com/store/account/subscriptions?package=x")',
    'Text("Delete this account?")',
    "accounts and accounting",
  ];
  const root = fixture({ "main/java/C.kt": ok.join("\n") + "\n" });
  try {
    assert.deepEqual(scanDirs(["main"], root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("binary files are skipped and a missing directory fails", () => {
  const root = fixture({ "main/res/a.png": Buffer.from([0x89, 0x50, 0x00, 0x75, 0x73, 0x64, 0x63]) });
  try {
    assert.deepEqual(scanDirs(["main"], root), []);
    assert.equal(scanDirs(["nope"], root)[0].rule, "directory missing");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
