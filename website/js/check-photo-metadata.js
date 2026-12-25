// Browser-only photo metadata scrubber (zero-cost features plan, item 11).
// Pure functions work on Uint8Array and run in Node for unit tests. Nothing is uploaded:
// the page reads the chosen file with File.arrayBuffer() and builds the download locally.

const te = new TextDecoder("latin1");

function ascii(bytes, start, len) {
  return te.decode(bytes.subarray(start, start + len));
}

function startsWith(bytes, offset, text) {
  if (offset + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i++) if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  return true;
}

function concat(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export function detectFormat(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && startsWith(bytes, 1, "PNG\r\n\x1a\n")) return "png";
  if (bytes.length >= 12 && startsWith(bytes, 0, "RIFF") && startsWith(bytes, 8, "WEBP")) return "webp";
  if (bytes.length >= 12 && startsWith(bytes, 4, "ftyp")) {
    const brand = ascii(bytes, 8, 4);
    if (["heic", "heix", "hevc", "hevx", "mif1", "msf1", "heim", "heis"].includes(brand)) return "heic";
    if (["avif", "avis"].includes(brand)) return "avif";
  }
  if (bytes.length >= 6 && (startsWith(bytes, 0, "GIF87a") || startsWith(bytes, 0, "GIF89a"))) return "gif";
  return "unknown";
}

// ---------- EXIF (TIFF) inspection ----------

const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

const TAG_INFO = {
  0x010f: ["camera", "Camera maker"],
  0x0110: ["camera", "Camera model"],
  0x0131: ["software", "Software"],
  0x013b: ["author", "Artist"],
  0x8298: ["author", "Copyright"],
  0x0132: ["date", "Date and time"],
  0x9003: ["date", "Date taken"],
  0x9004: ["date", "Date digitized"],
  0x9010: ["date", "Time zone"],
  0x9011: ["date", "Time zone (original)"],
  0xa431: ["serial", "Camera serial number"],
  0xa435: ["serial", "Lens serial number"],
  0xa433: ["camera", "Lens maker"],
  0xa434: ["camera", "Lens model"],
  0x9286: ["comment", "User comment"],
  0x010e: ["comment", "Image description"],
  0x9c9b: ["comment", "Title"],
  0x9c9c: ["comment", "Comment"],
  0x9c9d: ["author", "Author"],
  0x9c9e: ["comment", "Keywords"],
  0x9c9f: ["comment", "Subject"],
  0x8825: ["gps", "GPS location"],
  0x0112: ["orientation", "Orientation"],
  0xa420: ["serial", "Image unique ID"],
};

function readTiff(bytes, start, end) {
  const found = [];
  if (start + 8 > end) return found;
  const le = bytes[start] === 0x49 && bytes[start + 1] === 0x49;
  const be = bytes[start] === 0x4d && bytes[start + 1] === 0x4d;
  if (!le && !be) return found;
  const u16 = (o) => (le ? bytes[o] | (bytes[o + 1] << 8) : (bytes[o] << 8) | bytes[o + 1]);
  const u32 = (o) => (le
    ? (bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0
    : ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0);
  if (u16(start + 2) !== 42) return found;
  const seen = new Set();
  const readIfd = (rel, depth, isGps) => {
    if (depth > 4) return;
    let off = start + rel;
    if (off + 2 > end || seen.has(off)) return;
    seen.add(off);
    const count = u16(off);
    off += 2;
    for (let i = 0; i < count; i++, off += 12) {
      if (off + 12 > end) return;
      const tag = u16(off);
      const type = u16(off + 2);
      const n = u32(off + 4);
      const size = (TYPE_SIZE[type] || 1) * n;
      const valueOff = size > 4 ? start + u32(off + 8) : off + 8;
      if (isGps) {
        if (tag === 0x0002 || tag === 0x0004) found.push({ kind: "gps", label: "GPS coordinates" });
        else if (tag === 0x001d) found.push({ kind: "date", label: "GPS date" });
        continue;
      }
      if (tag === 0x8769 || tag === 0xa005) { readIfd(u32(off + 8), depth + 1, false); continue; }
      if (tag === 0x8825) { found.push({ kind: "gps", label: "GPS location" }); readIfd(u32(off + 8), depth + 1, true); continue; }
      const info = TAG_INFO[tag];
      if (!info) continue;
      let value = "";
      if (type === 2 && valueOff + size <= end) value = ascii(bytes, valueOff, size).replace(/\0.*$/s, "").trim();
      else if (tag === 0x0112 && type === 3) value = String(u16(valueOff));
      if (type === 2 && !value) continue;
      found.push({ kind: info[0], label: info[1], value });
    }
    if (off + 4 <= end && depth === 0) {
      const next = u32(off);
      if (next) readIfd(next, depth + 1, false); // thumbnail IFD
    }
  };
  readIfd(u32(start + 4), 0, false);
  return found;
}

function xmpFindings(text) {
  const found = [{ kind: "xmp", label: "XMP metadata" }];
  if (/GPSLatitude|GPSLongitude|exif:GPS/i.test(text)) found.push({ kind: "gps", label: "GPS location (XMP)" });
  if (/photoshop:DateCreated|xmp:CreateDate|xmp:ModifyDate/i.test(text)) found.push({ kind: "date", label: "Dates (XMP)" });
  if (/tiff:Make|tiff:Model|aux:Lens/i.test(text)) found.push({ kind: "camera", label: "Camera (XMP)" });
  if (/xmp:CreatorTool|photoshop:Software/i.test(text)) found.push({ kind: "software", label: "Software (XMP)" });
  if (/dc:creator|photoshop:AuthorsPosition/i.test(text)) found.push({ kind: "author", label: "Author (XMP)" });
  return found;
}

function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const f of list) {
    const key = f.kind + "|" + f.label + "|" + (f.value || "");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  return out;
}

// ---------- JPEG ----------

function jpegApp1(bytes, dataStart, dataEnd, found, removed) {
  if (startsWith(bytes, dataStart, "Exif\0\0")) {
    removed.push("EXIF");
    found.push(...readTiff(bytes, dataStart + 6, dataEnd));
    if (!found.some((f) => f.kind !== "orientation")) found.push({ kind: "other", label: "EXIF block" });
  } else if (startsWith(bytes, dataStart, "http://ns.adobe.com/xap/1.0/\0")) {
    removed.push("XMP");
    found.push(...xmpFindings(ascii(bytes, dataStart, dataEnd - dataStart)));
  } else if (startsWith(bytes, dataStart, "http://ns.adobe.com/xmp/extension/\0")) {
    removed.push("XMP (extended)");
    found.push({ kind: "xmp", label: "XMP metadata" });
  } else {
    removed.push("APP1");
    found.push({ kind: "other", label: "APP1 metadata" });
  }
}

function scrubJpeg(bytes) {
  const parts = [bytes.subarray(0, 2)];
  const found = [];
  const removed = [];
  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) throw new Error("jpeg-structure");
    let m = i;
    while (m < bytes.length && bytes[m] === 0xff) m++;
    if (m >= bytes.length) throw new Error("jpeg-structure");
    const marker = bytes[m];
    if (marker === 0xda || marker === 0xd9) {
      // Start of scan: copy the rest of the file unchanged, except metadata
      // segments that some editors place between scans.
      parts.push(stripBetweenScans(bytes.subarray(i), found, removed));
      i = bytes.length;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push(bytes.subarray(i, m + 1));
      i = m + 1;
      continue;
    }
    if (m + 3 > bytes.length) throw new Error("jpeg-structure");
    const len = (bytes[m + 1] << 8) | bytes[m + 2];
    if (len < 2 || m + 1 + len > bytes.length) throw new Error("jpeg-structure");
    const segEnd = m + 1 + len;
    const dataStart = m + 3;
    let drop = false;
    if (marker === 0xe1) { drop = true; jpegApp1(bytes, dataStart, segEnd, found, removed); }
    else if (marker === 0xed) {
      drop = true; removed.push("IPTC / Photoshop");
      const iptc = ascii(bytes, dataStart, segEnd - dataStart);
      found.push({ kind: "iptc", label: "IPTC / Photoshop metadata" });
      if (/City|Country|Location|Province/i.test(iptc)) found.push({ kind: "gps", label: "Place names (IPTC)" });
    } else if (marker === 0xfe) {
      drop = true; removed.push("Comment");
      found.push({ kind: "comment", label: "Comment", value: ascii(bytes, dataStart, Math.min(segEnd, dataStart + 120) - dataStart).trim() });
    } else if (marker >= 0xe3 && marker <= 0xec && marker !== 0xe2) {
      // APP3..APP12: vendor metadata (for example APP12 Ducky). Keep APP2 (ICC profile / MPF handled below).
      drop = true; removed.push("APP" + (marker - 0xe0));
      found.push({ kind: "other", label: "Vendor metadata (APP" + (marker - 0xe0) + ")" });
    } else if (marker === 0xef) {
      drop = true; removed.push("APP15");
      found.push({ kind: "other", label: "Vendor metadata (APP15)" });
    }
    if (!drop) parts.push(bytes.subarray(i, segEnd));
    i = segEnd;
  }
  return { out: concat(parts), found: dedupe(found), removed: [...new Set(removed)] };
}

function stripBetweenScans(tail, found, removed) {
  // tail starts at SOS (or EOI). Walk entropy-coded data; metadata segments between scans are removed.
  const parts = [];
  let segStart = 0;
  let i = 0;
  while (i < tail.length) {
    if (tail[i] !== 0xff) { i++; continue; }
    let m = i + 1;
    while (m < tail.length && tail[m] === 0xff) m++;
    if (m >= tail.length) break;
    const marker = tail[m];
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) { i = m + 1; continue; }
    if (marker === 0xda) {
      if (m + 3 > tail.length) break;
      const len = (tail[m + 1] << 8) | tail[m + 2];
      i = m + 1 + len;
      continue;
    }
    if (marker === 0xd9) { i = m + 1; continue; }
    if (m + 3 > tail.length) break;
    const len = (tail[m + 1] << 8) | tail[m + 2];
    const segEnd = m + 1 + len;
    const isMeta = marker === 0xe1 || marker === 0xed || marker === 0xfe || (marker >= 0xe3 && marker <= 0xef);
    if (isMeta && segEnd <= tail.length) {
      parts.push(tail.subarray(segStart, i));
      if (marker === 0xe1) jpegApp1(tail, m + 3, segEnd, found, removed);
      else { removed.push("Metadata between scans"); found.push({ kind: "other", label: "Metadata between scans" }); }
      segStart = segEnd;
    }
    i = segEnd;
  }
  parts.push(tail.subarray(segStart));
  return concat(parts);
}

// ---------- PNG ----------

const PNG_DROP = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);

function scrubPng(bytes) {
  const parts = [bytes.subarray(0, 8)];
  const found = [];
  const removed = [];
  let i = 8;
  let sawEnd = false;
  while (i + 12 <= bytes.length) {
    const len = ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
    const type = ascii(bytes, i + 4, 4);
    const end = i + 12 + len;
    if (end > bytes.length) throw new Error("png-structure");
    if (PNG_DROP.has(type)) {
      removed.push(type);
      if (type === "eXIf") {
        let s = i + 8;
        if (startsWith(bytes, s, "Exif\0\0")) s += 6;
        found.push(...readTiff(bytes, s, i + 8 + len));
        if (!found.some((f) => f.kind !== "orientation")) found.push({ kind: "other", label: "EXIF block" });
      } else if (type === "tIME") {
        found.push({ kind: "date", label: "Last modified time" });
      } else {
        const text = ascii(bytes, i + 8, len);
        const key = text.split("\0")[0];
        if (type === "iTXt" && /^XML:com\.adobe\.xmp$/i.test(key)) found.push(...xmpFindings(text));
        else found.push({ kind: "comment", label: "Text: " + key.slice(0, 40) });
      }
    } else {
      parts.push(bytes.subarray(i, end));
    }
    i = end;
    if (type === "IEND") { sawEnd = true; break; }
  }
  if (!sawEnd) throw new Error("png-structure");
  return { out: concat(parts), found: dedupe(found), removed: [...new Set(removed)] };
}

// ---------- WebP ----------

function u32le(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

function scrubWebp(bytes) {
  const found = [];
  const removed = [];
  const chunks = [];
  let i = 12;
  while (i + 8 <= bytes.length) {
    const type = ascii(bytes, i, 4);
    const len = u32le(bytes, i + 4);
    const end = i + 8 + len + (len & 1);
    if (i + 8 + len > bytes.length) throw new Error("webp-structure");
    if (type === "EXIF" || type === "XMP ") {
      removed.push(type.trim());
      if (type === "EXIF") {
        let s = i + 8;
        if (startsWith(bytes, s, "Exif\0\0")) s += 6;
        found.push(...readTiff(bytes, s, i + 8 + len));
        if (!found.some((f) => f.kind !== "orientation")) found.push({ kind: "other", label: "EXIF block" });
      } else {
        found.push(...xmpFindings(ascii(bytes, i + 8, len)));
      }
    } else {
      chunks.push({ type, bytes: bytes.subarray(i, Math.min(end, bytes.length)) });
    }
    i = end;
  }
  const body = [];
  for (const c of chunks) {
    const copy = new Uint8Array(c.bytes);
    if (c.type === "VP8X" && copy.length >= 9) copy[8] &= ~0x0c; // clear EXIF (0x08) and XMP (0x04) flags
    body.push(copy);
  }
  const payload = concat([bytes.subarray(8, 12), ...body]);
  const header = new Uint8Array(8);
  header.set([0x52, 0x49, 0x46, 0x46]);
  const size = payload.length;
  header[4] = size & 0xff; header[5] = (size >>> 8) & 0xff; header[6] = (size >>> 16) & 0xff; header[7] = (size >>> 24) & 0xff;
  return { out: concat([header, payload]), found: dedupe(found), removed: [...new Set(removed)] };
}

/** Inspect and strip metadata. Returns { format, output, found, removed, orientation }.
 *  Throws Error with a short internal code for unsupported or damaged files; the UI maps codes to sentences. */
export function scrubImage(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const format = detectFormat(bytes);
  let res;
  if (format === "jpeg") res = scrubJpeg(bytes);
  else if (format === "png") res = scrubPng(bytes);
  else if (format === "webp") res = scrubWebp(bytes);
  else { const e = new Error("unsupported"); e.format = format; throw e; }
  const orientation = res.found.find((f) => f.kind === "orientation");
  return {
    format,
    output: res.out,
    found: res.found.filter((f) => f.kind !== "orientation" || (f.value && f.value !== "1")),
    removed: res.removed,
    orientation: orientation ? Number(orientation.value) || 1 : 1,
    originalBytes: bytes.length,
    outputBytes: res.out.length,
  };
}

export const MIME = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
export const EXT = { jpeg: "jpg", png: "png", webp: "webp" };

export function cleanFileName(name, format) {
  const base = String(name || "photo").replace(/\.[^.]*$/, "").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 80) || "photo";
  return base + "-clean." + (EXT[format] || "img");
}

// ---------- Page wiring ----------

const COPY = {
  en: {
    kinds: { gps: "Location", camera: "Camera", date: "Date", software: "Software", author: "Author", serial: "Serial number", comment: "Comment", xmp: "XMP", iptc: "IPTC", other: "Other", orientation: "Orientation" },
    badType: "This file is not a JPEG, PNG or WebP photo. Choose a photo in one of those formats.",
    heic: "This looks like a HEIC photo. Your browser cannot remove its metadata without converting it, so export it as JPEG first and try again.",
    damaged: "This photo could not be read. It may be damaged or incomplete. Try another copy of the file.",
    tooBig: "This photo is too large to process in the browser. Choose a photo under 100 MB.",
    none: "No hidden metadata was found. The downloaded copy is identical in content, and nothing was sent anywhere.",
    foundN: (n) => "Found " + n + (n === 1 ? " metadata item." : " metadata items.") + " The clean copy below has them removed.",
    removedBlocks: "Removed blocks: ",
    size: (a, b) => "Size: " + a + " → " + b,
    orient: "This photo stores a rotation flag. After cleaning, some viewers may show it rotated.",
    ready: "Clean copy ready.",
  },
  es: {
    kinds: { gps: "Ubicación", camera: "Cámara", date: "Fecha", software: "Software", author: "Autor", serial: "Número de serie", comment: "Comentario", xmp: "XMP", iptc: "IPTC", other: "Otro", orientation: "Orientación" },
    badType: "Este archivo no es una foto JPEG, PNG ni WebP. Elige una foto en uno de esos formatos.",
    heic: "Parece una foto HEIC. Tu navegador no puede quitarle los metadatos sin convertirla, así que expórtala primero como JPEG e inténtalo de nuevo.",
    damaged: "No se pudo leer esta foto. Puede estar dañada o incompleta. Prueba con otra copia del archivo.",
    tooBig: "Esta foto es demasiado grande para procesarla en el navegador. Elige una foto de menos de 100 MB.",
    none: "No se encontraron metadatos ocultos. La copia descargada tiene el mismo contenido y no se envió nada a ningún sitio.",
    foundN: (n) => "Se encontraron " + n + (n === 1 ? " dato de metadatos." : " datos de metadatos.") + " La copia limpia de abajo ya no los tiene.",
    removedBlocks: "Bloques eliminados: ",
    size: (a, b) => "Tamaño: " + a + " → " + b,
    orient: "Esta foto guarda una marca de rotación. Después de limpiarla, algunos visores pueden mostrarla girada.",
    ready: "Copia limpia lista.",
  },
};

function fmtBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(2) + " MB";
}

function initPage() {
  const root = document.querySelector("[data-photo-tool]");
  if (!root) return;
  const lang = document.documentElement.lang === "es" ? "es" : "en";
  const t = COPY[lang];
  const input = root.querySelector("#ptFile");
  const drop = root.querySelector("#ptDrop");
  const status = root.querySelector("#ptStatus");
  const result = root.querySelector("#ptResult");
  const list = root.querySelector("#ptFound");
  const summary = root.querySelector("#ptSummary");
  const blocks = root.querySelector("#ptBlocks");
  const sizes = root.querySelector("#ptSizes");
  const orient = root.querySelector("#ptOrient");
  const link = root.querySelector("#ptDownload");
  const preview = root.querySelector("#ptPreview");
  let objectUrl = null;

  const showError = (msg) => {
    status.textContent = msg;
    status.dataset.tone = "bad";
    result.hidden = true;
  };

  async function handle(file) {
    if (!file) return;
    if (file.size > 100 * 1024 * 1024) { showError(t.tooBig); return; }
    let res;
    try {
      const buf = await file.arrayBuffer();
      res = scrubImage(new Uint8Array(buf));
    } catch (e) {
      const f = e && e.format;
      showError(f === "heic" || f === "avif" ? t.heic : (e && /structure/.test(e.message) ? t.damaged : t.badType));
      return;
    }
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    const blob = new Blob([res.output], { type: MIME[res.format] });
    objectUrl = URL.createObjectURL(blob);
    link.href = objectUrl;
    link.download = cleanFileName(file.name, res.format);
    // The site CSP allows images from 'self' and data:, not blob:, so the preview uses a data: URL.
    const reader = new FileReader();
    reader.onload = () => { preview.src = String(reader.result); preview.hidden = false; };
    reader.readAsDataURL(blob);
    list.replaceChildren();
    for (const f of res.found) {
      const li = document.createElement("li");
      const k = document.createElement("span");
      k.className = "pt-kind pt-kind-" + f.kind;
      k.textContent = t.kinds[f.kind] || t.kinds.other;
      const v = document.createElement("span");
      v.className = "pt-found-label";
      v.textContent = f.label + (f.value ? ": " + f.value : "");
      li.append(k, v);
      list.append(li);
    }
    list.hidden = res.found.length === 0;
    summary.textContent = res.found.length ? t.foundN(res.found.length) : t.none;
    blocks.textContent = res.removed.length ? t.removedBlocks + res.removed.join(", ") : "";
    blocks.hidden = !res.removed.length;
    sizes.textContent = t.size(fmtBytes(res.originalBytes), fmtBytes(res.outputBytes));
    orient.hidden = !(res.orientation && res.orientation !== 1);
    orient.textContent = t.orient;
    status.textContent = t.ready;
    status.dataset.tone = "ok";
    result.hidden = false;
    result.dataset.format = res.format;
    result.dataset.found = String(res.found.length);
  }

  input.addEventListener("change", () => handle(input.files && input.files[0]));
  if (drop) {
    ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("is-over"); }));
    ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("is-over"); }));
    drop.addEventListener("drop", (e) => { const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; handle(f); });
  }
  window.addEventListener("pagehide", () => { if (objectUrl) URL.revokeObjectURL(objectUrl); });
}

if (typeof document !== "undefined") initPage();
