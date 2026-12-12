// Fails when the forked NSIS template drifts from the Tauri CLI that renders it,
// or when a render drops the in-place upgrade marker or the reinstall page line.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PAGE_LINE = "Page custom PageReinstall PageLeaveReinstall";
const DOWNGRADE =
  "A newer version of VeritasVPN is already installed. Install the older version anyway?";
const TEMPLATE_REL = "./windows/installer.nsi";
const STOCK_APP_CHECK = /^!insertmacro\s+CheckIfAppIsRunning\b/;

export function repoRootFromHere(metaUrl) {
  return path.resolve(path.dirname(fileURLToPath(metaUrl)), "..");
}

export function renderTemplate(source, data = defaultRenderData()) {
  const ctx = { src: source.replace(/^\uFEFF/, ""), i: 0, data };
  const result = renderUntil(ctx, null);
  if (ctx.i !== ctx.src.length) {
    throw new Error("NSIS template renderer stopped early");
  }
  if (result.text.includes("{{")) {
    throw new Error("rendered installer.nsi still contains a template tag");
  }
  return result.text;
}

export function checkNsisTemplate({
  templatePath,
  packageJsonPath,
  windowsConfPath,
  renderedPath = null,
  hooksPath = null,
}) {
  const errors = [];
  const template = readFileSync(templatePath, "utf8");
  const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8"));
  const cli = pkg.devDependencies?.["@tauri-apps/cli"];
  const base = template.match(/^; VERITAS_NSIS_TEMPLATE_BASE:\s*(\d+\.\d+\.\d+)\s*$/m);
  if (!cli) {
    errors.push("clients/desktop/package.json does not pin @tauri-apps/cli");
  }
  if (!base) {
    errors.push("forked NSIS template is missing VERITAS_NSIS_TEMPLATE_BASE");
  }
  if (cli && base && cli !== base[1]) {
    errors.push(
      `@tauri-apps/cli is ${cli} but the forked NSIS template base is ${base[1]}`,
    );
  }

  const conf = JSON.parse(readFileSync(windowsConfPath, "utf8"));
  const configured = conf?.bundle?.windows?.nsis?.template;
  if (configured !== TEMPLATE_REL) {
    errors.push(`bundle.windows.nsis.template must be ${TEMPLATE_REL}`);
  }

  let rendered;
  try {
    rendered = renderTemplate(template);
  } catch (error) {
    errors.push(`rendered installer.nsi could not be produced: ${error.message}`);
    rendered = null;
  }
  if (rendered !== null) {
    errors.push(...renderedProblems(rendered, "rendered installer.nsi"));
  }

  if (renderedPath) {
    let fromBuild;
    try {
      fromBuild = readFileSync(renderedPath, "utf8");
    } catch (error) {
      errors.push(`rendered installer.nsi is missing (${renderedPath}): ${error.message}`);
      fromBuild = null;
    }
    if (fromBuild !== null) {
      errors.push(...renderedProblems(fromBuild, `rendered installer.nsi (${renderedPath})`));
    }
  }

  if (hooksPath) {
    let hooks;
    try {
      hooks = readFileSync(hooksPath, "utf8");
    } catch (error) {
      errors.push(`installer hooks are missing (${hooksPath}): ${error.message}`);
      hooks = null;
    }
    if (hooks !== null) errors.push(...hooksProblems(hooks));
  }

  return { ok: errors.length === 0, errors };
}

function codeLines(text) {
  return text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith(";") && !line.startsWith("#"));
}

function block(lines, startPattern, endPattern) {
  const start = lines.findIndex((line) => startPattern.test(line));
  if (start < 0) return null;
  const end = lines.findIndex((line, i) => i > start && endPattern.test(line));
  return end < 0 ? null : lines.slice(start + 1, end);
}

function indexOfLine(lines, pattern) {
  return lines.findIndex((line) => pattern.test(line));
}

function inOrder(lines, patterns) {
  let last = -1;
  for (const pattern of patterns) {
    const at = lines.findIndex((line, i) => i > last && pattern.test(line));
    if (at < 0) return false;
    last = at;
  }
  return true;
}

// The safe order of an install: the app file is free before the service is
// stopped, and the service is stopped before any file is copied. Tauri's
// stock CheckIfAppIsRunning must not come back; it aborted on a Windows
// service that only reads the app file, after the service was stopped.
function orderProblems(text, label) {
  const errors = [];
  const lines = codeLines(text);
  if (lines.some((line) => STOCK_APP_CHECK.test(line))) {
    errors.push(`${label} still calls Tauri's CheckIfAppIsRunning`);
  }
  const install = block(lines, /^Section Install$/, /^SectionEnd$/);
  if (!install) {
    errors.push(`${label} has no Section Install`);
  } else if (
    !inOrder(install, [
      /^!insertmacro NSIS_HOOK_PREINSTALL$/,
      /^!insertmacro VeritasCheckAppFree$/,
      /^!insertmacro VeritasStopServiceForUpgrade$/,
      /^!insertmacro VeritasPreCopyProbe$/,
      /^!insertmacro VeritasRetryFile\b/,
    ])
  ) {
    errors.push(`${label} must run PREINSTALL, the app file check and the service stop before copying files`);
  } else if (install.some((line) => /^File\s/.test(line))) {
    errors.push(`${label} copies a file outside the retry loop`);
  }
  const retry = macroLines(lines, "VeritasRetryFile");
  if (!retry) {
    errors.push(`${label} lacks VeritasRetryFile`);
  } else if (
    !retry.includes("SetOverwrite try") ||
    !retry.some((line) => line.startsWith("IfErrors")) ||
    indexOfLine(retry, /^File\s/) < 0
  ) {
    errors.push(`${label} must retry a locked file with SetOverwrite try and IfErrors, without the stock dialog`);
  } else {
    const copied = indexOfLine(retry, /^File\s/);
    const touched = indexOfLine(retry, /^StrCpy \$VeritasFilesTouched 1$/);
    if (touched < 0 || touched < copied) {
      errors.push(`${label} must mark files copied only after a File instruction succeeds`);
    }
  }
  const uninstall = block(lines, /^Section Uninstall$/, /^SectionEnd$/);
  if (!uninstall) {
    errors.push(`${label} has no Section Uninstall`);
  } else if (
    !inOrder(uninstall, [
      /^!insertmacro NSIS_HOOK_PREUNINSTALL$/,
      /^!insertmacro VeritasCheckUninstallFree$/,
      /^!insertmacro VeritasPreDeleteProbe$/,
      /^!insertmacro VeritasRemoveService$/,
      /^!insertmacro VeritasRetryDelete\b/,
    ])
  ) {
    errors.push(`${label} must check the app file before removing the service or any file`);
  } else {
    const removeAt = indexOfLine(uninstall, /^!insertmacro VeritasRemoveService$/);
    const earlyDelete = uninstall.findIndex((line, i) => i < removeAt && /^Delete\s/.test(line));
    if (earlyDelete >= 0) {
      errors.push(`${label} deletes a file before the service is removed`);
    }
  }
  const del = macroLines(lines, "VeritasRetryDelete");
  if (!del || indexOfLine(del, /^Delete\s/) < 0 || !del.some((line) => line.startsWith("IfErrors") || line.startsWith("IfFileExists"))) {
    errors.push(`${label} must retry deleting a locked file`);
  }
  const failed = block(lines, /^Function \.onInstFailed$/, /^FunctionEnd$/);
  if (!failed || indexOfLine(failed, /^!insertmacro VeritasRestoreService\b/) < 0) {
    errors.push(`${label} .onInstFailed does not restore the service`);
  }
  for (const marker of [
    "VERITAS_APP_FREE_CHECK",
    "VERITAS_UNINSTALL_FREE_CHECK",
    "VERITAS_RESTORE_ON_FAILURE",
  ]) {
    if (!text.includes(marker)) errors.push(`${label} lacks ${marker}`);
  }
  return errors;
}

function macroLines(lines, name) {
  return block(lines, new RegExp(`^!macro ${name}(\\s|$)`), /^!macroend$/);
}

export function hooksProblems(text) {
  const errors = [];
  const lines = codeLines(text);
  const need = (name) => {
    const body = macroLines(lines, name);
    if (!body) errors.push(`hooks.nsh lacks macro ${name}`);
    return body ?? [];
  };
  const pre = need("NSIS_HOOK_PREINSTALL");
  for (const cmd of ["stop", "reset", "uninstall"]) {
    if (pre.some((line) => line.includes(`veritas-service.exe" ${cmd}`))) {
      errors.push(`PREINSTALL must not run the service ${cmd}; it runs before the app file check`);
    }
  }
  const prompt = indexOfLine(pre, /^MessageBox MB_OKCANCEL/);
  const close = indexOfLine(pre, /^!insertmacro StopDesktopAndHelper$/);
  if (prompt < 0) {
    errors.push("PREINSTALL lacks the OK/Cancel prompt before closing VeritasVPN");
  } else {
    const guard = pre.slice(0, prompt);
    if (
      !guard.includes("${IfNot} ${Silent}") ||
      !guard.includes("${AndIf} $PassiveMode != 1") ||
      !guard.includes("${AndIf} $UpdateMode != 1")
    ) {
      errors.push("the prompt must be skipped for silent, passive and /UPDATE installs");
    }
    if (close < 0 || close < prompt) {
      errors.push("the prompt must come before the app is closed");
    }
  }
  if (lines.some((line) => /Wait-Process|powershell/i.test(line))) {
    errors.push(
      "hooks must not wait with PowerShell Wait-Process; it fails for a process that is already gone and logs a false proc_wait=timeout",
    );
  }
  const closeImage = need("VeritasCloseImage");
  const timeoutAt = closeImage.findIndex((line) => line === 'StrCpy $R4 "timeout"');
  if (timeoutAt < 1 || closeImage[timeoutAt - 1] !== "${If} $R7 == 0") {
    errors.push("proc_wait=timeout must only be set when the program was still listed after the last try");
  }
  const unpre = need("NSIS_HOOK_PREUNINSTALL");
  if (unpre.some((line) => line.includes('veritas-service.exe" uninstall'))) {
    errors.push("PREUNINSTALL must not remove the service before the app file check");
  }
  const stop = need("VeritasStopServiceForUpgrade");
  if (
    !inOrder(stop, [
      /veritas-service\.exe" stop/,
      /^!insertmacro VeritasWaitFileFree "\$INSTDIR\\service\\veritas-service\.exe"/,
      /^!insertmacro VeritasRestoreService\b/,
      /^!insertmacro VeritasProbeCriticalFiles pre_reset_probe$/,
      /^!insertmacro VeritasRestoreService\b/,
      /veritas-service\.exe" reset/,
    ])
  ) {
    errors.push("the service stop must check its files and restore on failure before reset and before files are copied");
  } else {
    const firstReset = indexOfLine(stop, /veritas-service\.exe" reset/);
    const firstStop = indexOfLine(stop, /veritas-service\.exe" stop/);
    const lastRestore = stop.findLastIndex((line) => /^!insertmacro VeritasRestoreService\b/.test(line));
    if (firstReset < firstStop || firstReset < lastRestore) {
      errors.push("the service stop must check its files and restore on failure before reset and before files are copied");
    }
  }
  if (stop.some((line) => line === "StrCpy $VeritasFilesTouched 1")) {
    errors.push("the service stop must not mark files copied before the copy");
  }
  const critical = need("VeritasProbeCriticalFiles");
  for (const path of [
    "$INSTDIR\\${MAINBINARYNAME}.exe",
    "$INSTDIR\\service\\veritas-service.exe",
    "$INSTDIR\\service\\wireguard.dll",
    "$INSTDIR\\service\\wstunnel.exe",
  ]) {
    if (!critical.some((line) => line.includes(path))) {
      errors.push(`the pre-copy probe must wait on ${path}`);
    }
  }
  const precopy = need("VeritasPreCopyProbe");
  if (
    !precopy.some((line) => line.includes("VeritasProbeCriticalFiles pre_copy_probe")) ||
    !precopy.some((line) => line.startsWith("!insertmacro VeritasRestoreService"))
  ) {
    errors.push("the pre-copy probe must recheck the files after reset and restore the service on failure");
  }
  const predelete = need("VeritasPreDeleteProbe");
  if (!predelete.some((line) => line.includes("VeritasWaitFileFree") && line.includes("${MAINBINARYNAME}.exe"))) {
    errors.push("uninstall must probe the app file again before the service is removed");
  }
  if (predelete.some((line) => line.includes('veritas-service.exe" uninstall'))) {
    errors.push("the pre-delete probe must not remove the service");
  }
  const fail = need("VeritasFail");
  if (
    !fail.some((line) => line.includes("${Silent}")) ||
    !fail.some((line) => line.includes("$PassiveMode")) ||
    !fail.some((line) => line.includes("$UpdateMode"))
  ) {
    errors.push("failure text must not pop up for silent, passive or /UPDATE installs");
  }
  const restore = need("VeritasRestoreService");
  if (
    !restore.includes("${If} $VeritasFilesTouched != 1") ||
    !restore.includes("${AndIf} $VeritasSvcWasRunning == 1")
  ) {
    errors.push("the restore must only start a service that was running, before any file was copied");
  }
  for (const name of ["VeritasCheckAppFree", "VeritasCheckUninstallFree"]) {
    const body = need(name);
    if (!body.some((line) => line.startsWith("!insertmacro VeritasWaitFileFree"))) {
      errors.push(`${name} must check that the app file can be replaced`);
    }
  }
  for (const line of lines) {
    const fail = line.match(/^!insertmacro VeritasFail "(.*)"$/);
    if (fail && /\d/.test(fail[1])) {
      errors.push(`failure message shows a code or number: ${fail[1]}`);
    }
  }
  const ask = lines.find((line) => line.startsWith("MessageBox MB_OKCANCEL"));
  if (ask && /\d/.test(ask.replace(/\$\\n/g, ""))) {
    errors.push("the prompt shows a code or number");
  }
  return errors;
}

function renderedProblems(text, label) {
  const errors = [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((line) => line.trim());
  if (lines.filter((line) => line === PAGE_LINE).length !== 1) {
    errors.push(`${label} page line was altered`);
  }
  if (!text.includes("VERITAS_SKIP_REINSTALL_PAGE")) {
    errors.push(`${label} lacks the marker`);
  }
  if (!text.includes("VERITAS_SKIP_DIRECTORY_PAGE")) {
    errors.push(`${label} lacks the directory-page marker`);
  }
  if (!lines.includes("!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipDirectoryIfExisting")) {
    errors.push(`${label} directory page no longer skips an existing install`);
  }
  if (!text.includes("StrCpy $VeritasExistingInstall 1")) {
    errors.push(`${label} does not record an existing install`);
  }
  if (!text.includes(DOWNGRADE) || !text.includes("MB_DEFBUTTON2")) {
    errors.push(`${label} downgrade confirmation was altered`);
  }
  errors.push(...orderProblems(text, label));
  return errors;
}

function defaultRenderData() {
  return {
    compression: "lzma",
    installer_hooks: "hooks.nsh",
    signed_plugins_path: "",
    allow_downgrades: true,
    display_language_selector: false,
    install_mode: "perMachine",
    languages: ["English"],
    language_files: ["English.nsh"],
    resources: [],
    resources_dirs: [],
    binaries: [],
    file_associations: [],
    deep_link_protocols: [],
    resources_ancestors: [],
  };
}

function renderUntil(ctx, stop) {
  let buf = "";
  while (ctx.i < ctx.src.length) {
    if (ctx.src[ctx.i] !== "{" || ctx.src[ctx.i + 1] !== "{") {
      buf += ctx.src[ctx.i++];
      continue;
    }
    const tag = classify(readTag(ctx));
    if (tag.type === "end") {
      if (stop && tag.name === stop) return { text: buf, ended: tag.name };
      throw new Error(`unexpected closing tag {{/${tag.name}}}`);
    }
    if (tag.type === "else") {
      if (stop === "if") return { text: buf, ended: "else" };
      throw new Error("unexpected {{else}}");
    }
    if (tag.type === "if") {
      const branch = renderUntil(ctx, "if");
      let other = "";
      if (branch.ended === "else") {
        const rest = renderUntil(ctx, "if");
        if (rest.ended !== "if") throw new Error("unclosed {{#if}}");
        other = rest.text;
      } else if (branch.ended !== "if") {
        throw new Error("unclosed {{#if}}");
      }
      buf += truthy(lookup(ctx.data, tag.name)) ? branch.text : other;
      continue;
    }
    if (tag.type === "each") {
      const body = captureEachBody(ctx);
      buf += renderEach(body, ctx.data, tag.name);
      continue;
    }
    buf += stringify(lookup(ctx.data, tag.name));
  }
  if (stop) throw new Error(`unclosed {{#${stop}}}`);
  return { text: buf, ended: null };
}

function captureEachBody(ctx) {
  const start = ctx.i;
  let depth = 0;
  while (ctx.i < ctx.src.length) {
    if (ctx.src[ctx.i] !== "{" || ctx.src[ctx.i + 1] !== "{") {
      ctx.i++;
      continue;
    }
    const tagStart = ctx.i;
    const tag = classify(readTag(ctx));
    if (tag.type === "each") {
      depth++;
    } else if (tag.type === "end" && tag.name === "each") {
      if (depth === 0) return ctx.src.slice(start, tagStart);
      depth--;
    }
  }
  throw new Error("unclosed {{#each}}");
}

function renderEach(body, data, name) {
  const value = lookup(data, name);
  const items = Array.isArray(value) ? value : [];
  let out = "";
  for (const item of items) {
    out += renderTemplate(body, { ...data, this: item });
  }
  return out;
}

function readTag(ctx) {
  const end = ctx.src.indexOf("}}", ctx.i + 2);
  if (end < 0) throw new Error("unclosed template tag");
  const inner = ctx.src.slice(ctx.i + 2, end);
  ctx.i = end + 2;
  return inner;
}

function classify(raw) {
  let tag = raw.trim();
  if (tag.startsWith("~")) tag = tag.slice(1).trim();
  if (tag.endsWith("~")) tag = tag.slice(0, -1).trim();
  if (tag.startsWith("#if ")) return { type: "if", name: tag.slice(4).trim() };
  if (tag.startsWith("#each ")) {
    const name = tag
      .slice(6)
      .trim()
      .replace(/\s+as\s+\|[^|]*\|\s*$/, "")
      .trim();
    return { type: "each", name };
  }
  if (tag.startsWith("/")) return { type: "end", name: tag.slice(1).trim() };
  if (tag === "else") return { type: "else" };
  return { type: "var", name: tag };
}

function lookup(data, name) {
  if (name === "this") return data.this ?? "";
  if (Object.prototype.hasOwnProperty.call(data, name)) return data[name];
  return "";
}

function truthy(value) {
  if (value === undefined || value === null || value === false || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function stringify(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

function main() {
  const root = repoRootFromHere(import.meta.url);
  let renderedPath = null;
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--rendered") {
      renderedPath = args[i + 1];
      if (!renderedPath) {
        console.error("--rendered needs the path of the Tauri-rendered installer.nsi");
        process.exit(1);
      }
      i++;
      continue;
    }
    console.error(`unknown argument ${args[i]}`);
    process.exit(1);
  }
  const result = checkNsisTemplate({
    templatePath: path.join(root, "clients/desktop/src-tauri/windows/installer.nsi"),
    packageJsonPath: path.join(root, "clients/desktop/package.json"),
    windowsConfPath: path.join(root, "clients/desktop/src-tauri/tauri.windows.conf.json"),
    renderedPath: renderedPath ? path.resolve(renderedPath) : null,
    hooksPath: path.join(root, "clients/desktop/src-tauri/windows/hooks.nsh"),
  });
  if (!result.ok) {
    for (const error of result.errors) console.error(error);
    process.exit(1);
  }
  console.log("nsis template ok");
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
