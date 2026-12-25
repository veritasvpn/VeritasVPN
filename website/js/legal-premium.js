// PR 7: small helpers for the legal/support pages. Visual only; never changes legal text.
// Support snippet copy buttons copy the text of the snippet beside them.
const isEs = () => String(document.documentElement.lang || "en").toLowerCase().startsWith("es");

for (const btn of document.querySelectorAll("[data-pp-legal-copy]")) {
  const box = btn.closest(".pp-legal-snippet");
  const pre = box && box.querySelector("pre.support-snippet");
  if (!pre) continue;
  const idle = btn.querySelector("[data-pp-swap-idle]");
  const label = () => (isEs() ? "Copiar este bloque" : "Copy this block");
  btn.setAttribute("aria-label", label());
  btn.addEventListener("click", async () => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(pre.textContent.trim());
      ok = true;
    } catch {
      ok = false;
    }
    btn.classList.toggle("is-copied", ok);
    let status = box.querySelector(".pp-legal-copy-status");
    if (!status) {
      status = document.createElement("span");
      status.className = "pp-legal-copy-status";
      status.setAttribute("role", "status");
      box.append(status);
    }
    status.textContent = ok
      ? (isEs() ? "Bloque copiado al portapapeles." : "Block copied to the clipboard.")
      : (isEs() ? "No se pudo copiar. Selecciona el bloque y cópialo manualmente." : "Could not copy. Select the block and copy it manually.");
    if (idle && !ok) btn.classList.remove("is-copied");
  });
}
