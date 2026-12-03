// Fails when the forked NSIS template drifts from the Tauri CLI that renders it,
// or when a render drops the in-place upgrade marker or the reinstall page line.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PAGE_LINE = "Page custom PageReinstall PageLeaveReinstall";
const DOWNGRADE =
  "A newer version of VeritasVPN is already installed. Install the older version anyway?";
const TEMPLATE_REL = "./windows/installer.nsi";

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

  return { ok: errors.length === 0, errors };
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
