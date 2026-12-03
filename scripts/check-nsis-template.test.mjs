import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { checkNsisTemplate, renderTemplate, repoRootFromHere } from "./check-nsis-template.mjs";

const root = repoRootFromHere(import.meta.url);
const templatePath = path.join(root, "clients/desktop/src-tauri/windows/installer.nsi");
const packageJsonPath = path.join(root, "clients/desktop/package.json");
const windowsConfPath = path.join(root, "clients/desktop/src-tauri/tauri.windows.conf.json");

function checkRepo(overrides = {}) {
  return checkNsisTemplate({
    templatePath,
    packageJsonPath,
    windowsConfPath,
    ...overrides,
  });
}

test("forked template matches the pinned Tauri CLI and keeps the in-place page", () => {
  const result = checkRepo();
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
});

test("render replaces placeholders and drops the unused plugin path", () => {
  const rendered = renderTemplate(readFileSync(templatePath, "utf8"));
  assert.equal(rendered.includes("{{"), false);
  assert.match(rendered, /SetCompressor \/SOLID "lzma"/);
  assert.match(rendered, /!include "hooks\.nsh"/);
  assert.equal(rendered.includes("!addplugindir"), true);
  assert.equal(rendered.includes("signed_plugins_path"), false);
});

test("a different CLI version, a missing marker, or an altered page line fails", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nsis-template-"));
  try {
    const pkgPath = path.join(dir, "package.json");
    writeFileSync(pkgPath, JSON.stringify({ devDependencies: { "@tauri-apps/cli": "9.9.9" } }));
    const wrongVersion = checkRepo({ packageJsonPath: pkgPath });
    assert.match(wrongVersion.errors.join("\n"), /@tauri-apps\/cli is 9\.9\.9/);

    const missingMarker = path.join(dir, "missing-marker.nsi");
    writeFileSync(
      missingMarker,
      readFileSync(templatePath, "utf8").replace("; VERITAS_SKIP_REINSTALL_PAGE\n", ""),
    );
    const missing = checkRepo({ templatePath: missingMarker });
    assert.match(missing.errors.join("\n"), /lacks the marker/);

    const altered = path.join(dir, "altered-page.nsi");
    writeFileSync(
      altered,
      readFileSync(templatePath, "utf8").replace(
        /^Page custom PageReinstall PageLeaveReinstall\r?$/m,
        "Page custom PageReinstallOnly",
      ),
    );
    const alteredResult = checkRepo({ templatePath: altered });
    assert.match(alteredResult.errors.join("\n"), /page line was altered/);

    const renderedPath = path.join(dir, "installer.nsi");
    writeFileSync(renderedPath, "Page custom PageReinstallOnly\n");
    const rendered = checkRepo({ renderedPath });
    assert.match(rendered.errors.join("\n"), /lacks the marker/);
    assert.match(rendered.errors.join("\n"), /page line was altered/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the checker command exits 0 for this repo", () => {
  const result = spawnSync(process.execPath, [path.join(root, "scripts/check-nsis-template.mjs")], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /nsis template ok/);
});
