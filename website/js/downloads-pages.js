/**
 * PR 3 helpers for the downloads page and install guides (EN + ES). First-party, no dependencies.
 * Copy buttons ([data-dl-copy="text"]) copy the command or checksum to the clipboard. The
 * check-mark and label swap come from premium-pages.js via [data-pp-copy].
 * Nothing here changes download links, versions or checksums.
 */

function fallbackCopy(text) {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.className = "dl-copy-buffer";
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  area.remove();
  return ok;
}

async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  }
  return fallbackCopy(text);
}

function initCopy() {
  document.querySelectorAll("[data-dl-copy]").forEach((btn) => {
    const status = btn.parentElement && btn.parentElement.querySelector(".dl-copy-status");
    btn.addEventListener("click", async () => {
      const ok = await copyText(btn.getAttribute("data-dl-copy") || "");
      if (!status) return;
      const es = document.documentElement.lang === "es";
      status.textContent = ok ? (es ? "Copiado al portapapeles" : "Copied to clipboard") : (es ? "No se pudo copiar" : "Could not copy");
    });
  });
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initCopy);
else initCopy();
