import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

import {
  checkNsisTemplate,
  hooksProblems,
  renderTemplate,
  repoRootFromHere,
} from "./check-nsis-template.mjs";

const root = repoRootFromHere(import.meta.url);
const templatePath = path.join(root, "clients/desktop/src-tauri/windows/installer.nsi");
const packageJsonPath = path.join(root, "clients/desktop/package.json");
const windowsConfPath = path.join(root, "clients/desktop/src-tauri/tauri.windows.conf.json");
const hooksPath = path.join(root, "clients/desktop/src-tauri/windows/hooks.nsh");

function checkRepo(overrides = {}) {
  return checkNsisTemplate({
    templatePath,
    packageJsonPath,
    windowsConfPath,
    hooksPath,
    ...overrides,
  });
}

function withTemplate(dir, name, edit) {
  const file = path.join(dir, name);
  const text = readFileSync(templatePath, "utf8");
  const changed = edit(text);
  assert.notEqual(changed, text, `${name} edit did not apply`);
  writeFileSync(file, changed);
  return file;
}

function editHooks(edit) {
  const text = readFileSync(hooksPath, "utf8");
  const changed = edit(text);
  assert.notEqual(changed, text, "hooks edit did not apply");
  return hooksProblems(changed).join("\n");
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

test("the stock CheckIfAppIsRunning, or the service stop before the app check, fails", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nsis-order-"));
  try {
    // The 0.2.104 shape: stock Restart Manager check right after PREINSTALL.
    const stock = withTemplate(dir, "stock.nsi", (text) =>
      text.replace(
        "  !insertmacro VeritasCheckAppFree\n  !insertmacro VeritasStopServiceForUpgrade\n",
        '  !insertmacro CheckIfAppIsRunning "$INSTDIR\\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"\n',
      ),
    );
    const stockErrors = checkRepo({ templatePath: stock }).errors.join("\n");
    assert.match(stockErrors, /still calls Tauri's CheckIfAppIsRunning/);
    assert.match(stockErrors, /before copying files/);

    const swapped = withTemplate(dir, "swapped.nsi", (text) =>
      text.replace(
        "  !insertmacro VeritasCheckAppFree\n  !insertmacro VeritasStopServiceForUpgrade\n",
        "  !insertmacro VeritasStopServiceForUpgrade\n  !insertmacro VeritasCheckAppFree\n",
      ),
    );
    assert.match(checkRepo({ templatePath: swapped }).errors.join("\n"), /before copying files/);

    const unOrder = withTemplate(dir, "uninstall.nsi", (text) =>
      text.replace(
        "  !insertmacro VeritasCheckUninstallFree\n  !insertmacro VeritasPreDeleteProbe\n  !insertmacro VeritasRemoveService\n",
        "  !insertmacro VeritasCheckUninstallFree\n  !insertmacro VeritasRemoveService\n  !insertmacro VeritasPreDeleteProbe\n",
      ),
    );
    assert.match(
      checkRepo({ templatePath: unOrder }).errors.join("\n"),
      /before removing the service/,
    );

    const bareFile = withTemplate(dir, "bare-file.nsi", (text) =>
      text.replace(
        "  !insertmacro VeritasStopServiceForUpgrade\n",
        "  !insertmacro VeritasStopServiceForUpgrade\n  File \"locked.exe\"\n",
      ),
    );
    assert.match(checkRepo({ templatePath: bareFile }).errors.join("\n"), /outside the retry loop/);

    const forced = withTemplate(dir, "forced-overwrite.nsi", (text) =>
      text.replace("\n  SetOverwrite try\n", "\n  SetOverwrite on\n"),
    );
    assert.match(
      checkRepo({ templatePath: forced }).errors.join("\n"),
      /SetOverwrite try/,
    );

    const noRestore = withTemplate(dir, "no-restore.nsi", (text) =>
      text.replace("  !insertmacro VeritasRestoreService oninstfailed\n", ""),
    );
    assert.match(
      checkRepo({ templatePath: noRestore }).errors.join("\n"),
      /\.onInstFailed does not restore the service/,
    );

    // The rendered file from the real Tauri build gets the same checks.
    const renderedPath = path.join(dir, "rendered.nsi");
    writeFileSync(renderedPath, renderTemplate(readFileSync(stock, "utf8")));
    assert.match(
      checkRepo({ renderedPath }).errors.join("\n"),
      /rendered installer\.nsi \(.*\) still calls Tauri's CheckIfAppIsRunning/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hooks keep the service running until the app file is free", () => {
  assert.deepEqual(hooksProblems(readFileSync(hooksPath, "utf8")), []);

  // 0.2.104 stopped the service and cleared the session inside PREINSTALL.
  const early = editHooks((text) =>
    text.replace(
      "  !insertmacro StopDesktopAndHelper\n!macroend\n\n; Replaces Tauri's",
      '  !insertmacro StopDesktopAndHelper\n  ExecWait \'"$INSTDIR\\service\\veritas-service.exe" stop\' $0\n  ExecWait \'"$INSTDIR\\service\\veritas-service.exe" reset\' $0\n!macroend\n\n; Replaces Tauri\'s',
    ),
  );
  assert.match(early, /PREINSTALL must not run the service stop/);
  assert.match(early, /PREINSTALL must not run the service reset/);

  const unEarly = editHooks((text) =>
    text.replace(
      '  FileClose $9\n  !insertmacro StopDesktopAndHelper\n!macroend',
      '  FileClose $9\n  !insertmacro StopDesktopAndHelper\n  ExecWait \'"$INSTDIR\\service\\veritas-service.exe" uninstall\' $0\n!macroend',
    ),
  );
  assert.match(unEarly, /PREUNINSTALL must not remove the service/);

  const resetFirst = editHooks((text) =>
    text.replace(
      "  ${If} ${FileExists} \"$INSTDIR\\service\\veritas-service.exe\"\n    ExecWait '\"$INSTDIR\\service\\veritas-service.exe\" stop' $0\n",
      "  ${If} ${FileExists} \"$INSTDIR\\service\\veritas-service.exe\"\n    ExecWait '\"$INSTDIR\\service\\veritas-service.exe\" reset' $0\n    ExecWait '\"$INSTDIR\\service\\veritas-service.exe\" stop' $0\n",
    ),
  );
  assert.match(resetFirst, /restore on failure before reset/);

  const anyState = editHooks((text) => text.replace("  ${If} $VeritasFilesTouched != 1\n", "  ${If} 1 == 1\n"));
  assert.match(anyState, /only start a service that was running, before any file was copied/);

  // proc_wait=timeout must mean the program really stayed running.
  const psWait = editHooks((text) =>
    text.replace(
      "  ExecWait 'taskkill /F /IM ${image}' $0\n",
      "  ExecWait 'taskkill /F /IM ${image}' $0\n  nsExec::ExecToStack 'powershell.exe -Command \"Wait-Process -Name x -Timeout 15\"'\n",
    ),
  );
  assert.match(psWait, /must not wait with PowerShell Wait-Process/);

  const alwaysTimeout = editHooks((text) => text.replace("  ${If} $R7 == 0\n    StrCpy $R4 \"timeout\"", "  ${If} 1 == 1\n    StrCpy $R4 \"timeout\""));
  assert.match(alwaysTimeout, /proc_wait=timeout must only be set/);

  const unguarded = editHooks((text) => text.replace("  ${AndIf} $UpdateMode != 1\n", ""));
  assert.match(unguarded, /skipped for silent, passive and \/UPDATE installs/);

  const noPrompt = editHooks((text) => text.replace(/MessageBox MB_OKCANCEL[^\n]*\n/, ""));
  assert.match(noPrompt, /lacks the OK\/Cancel prompt/);

  const coded = editHooks((text) =>
    text.replace(
      "Close that program and run setup again. Nothing was changed.",
      "Close that program and run setup again (error 32).",
    ),
  );
  assert.match(coded, /shows a code or number/);

  const markedEarly = editHooks((text) =>
    text.replace(
      "!insertmacro VeritasProbeCriticalFiles pre_reset_probe\n",
      "!insertmacro VeritasProbeCriticalFiles pre_reset_probe\n  StrCpy $VeritasFilesTouched 1\n",
    ),
  );
  assert.match(markedEarly, /must not mark files copied/);

  const boxed = editHooks((text) =>
    text.replace(
      "${If} $PassiveMode == 1\n    ${OrIf} $UpdateMode == 1\n",
      "${If} 1 == 0\n",
    ),
  );
  assert.match(boxed, /must not pop up for silent, passive or \/UPDATE/);
});
