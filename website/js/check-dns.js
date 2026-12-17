import {
  setStatus,
  setCheckBusy,
  checkCopy,
  describeCheckError,
  fetchJson,
} from "/js/check-common.js";
import { classifyResolver, dnsVisibility } from "/js/check-verdict.js";
import {
  fill,
  toolLang,
  setRunState,
  renderSteps,
  hideSteps,
  showTileSkeletons,
  renderTiles,
  setVerdict,
} from "/js/check-ui.js?v=tool1";
import { toolCopy } from "/js/check-tool-copy.js?v=tool3";

const root = document.querySelector(".tool-page");
const status = document.getElementById("status");
const results = document.getElementById("results");
const verdictCard = document.getElementById("outcome");
const btn = document.getElementById("runCheck");
const steps = document.getElementById("steps");
const ring = document.getElementById("probeRing");
const ringCount = document.getElementById("probeCount");
const chips = document.getElementById("resolverChips");
const meta = document.getElementById("dnsMeta");

async function probeOnce(baseUrl, n) {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 8000);
  try {
    const url = baseUrl + (baseUrl.includes("?") ? "&" : "?") + "_=" + Date.now() + "-" + n;
    const res = await fetch(url, { signal: ctrl.signal, cache: "no-store", mode: "cors", redirect: "follow" });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

function setProgress(done, total, t) {
  if (ring) {
    ring.style.setProperty("--p", total ? String(done / total) : "0");
    ring.classList.toggle("is-empty", !done);
  }
  if (ringCount) ringCount.textContent = total ? fill(t.dns.ofTotal, { done, total }) : "—";
}

function operatorName(resolver, t) {
  return t.dns.operators[classifyResolver(resolver)] || t.dns.operators.unknown;
}

function resetChips(t) {
  if (!chips) return;
  chips.replaceChildren();
  const empty = document.createElement("li");
  empty.className = "tool-chip-empty";
  empty.textContent = t.dns.noneYet;
  chips.append(empty);
}

function upsertChip(resolver, t) {
  if (!chips) return;
  chips.querySelector(".tool-chip-empty")?.remove();
  let chip = chips.querySelector('[data-ip="' + CSS.escape(resolver.ip) + '"]');
  if (!chip) {
    chip = document.createElement("li");
    chip.className = "tool-chip";
    chip.dataset.ip = resolver.ip;
    const name = document.createElement("span");
    name.className = "tool-chip-name";
    name.textContent = operatorName(resolver, t);
    const count = document.createElement("span");
    count.className = "tool-chip-count";
    chip.append(name, count);
    chips.append(chip);
  }
  chip.querySelector(".tool-chip-count").textContent = resolver.hits + "×";
}

async function run() {
  if (!btn) return;
  const lang = toolLang();
  const copy = checkCopy();
  const page = copy.dnsPage;
  const t = toolCopy[lang];
  setRunState(root, "checking");
  setCheckBusy(btn, true, page.busy);
  setVerdict(verdictCard, null);
  showTileSkeletons(results, 4);
  resetChips(t);
  setProgress(0, 0, t);
  if (meta) meta.hidden = true;
  renderSteps(steps, t.dns.steps, 0, t);
  setStatus(status, "running", page.starting);
  try {
    const session = await fetchJson("/api/check/dns/session", { method: "POST" });
    const count = session.probes || 6;
    const baseUrl = session.probeUrl || "https://edns.ip-api.com/json";
    renderSteps(steps, t.dns.steps, 1, t);
    setProgress(0, count, t);
    const resolverMap = new Map();
    for (let i = 0; i < count; i += 1) {
      setStatus(status, "running", page.probing, { progress: i, total: count });
      const ans = await probeOnce(baseUrl, i);
      const dns = ans && ans.dns;
      if (dns && dns.ip) {
        if (!resolverMap.has(dns.ip)) resolverMap.set(dns.ip, { ip: dns.ip, geo: dns.geo || "", hits: 0 });
        const r = resolverMap.get(dns.ip);
        r.hits += 1;
        upsertChip(r, t);
      }
      setProgress(i + 1, count, t);
      setStatus(status, "running", page.probing, { progress: i + 1, total: count });
    }
    renderSteps(steps, t.dns.steps, 2, t);
    const resolvers = [...resolverMap.values()].sort((a, b) => b.hits - a.hits);
    const method = t.dns.method;
    if (meta) {
      meta.textContent = fill(t.dns.meta, { session: session.sessionId || "—", method });
      meta.hidden = false;
    }
    if (!resolvers.length) {
      results.classList.remove("is-loading");
      results.replaceChildren();
      setRunState(root, "neutral");
      setStatus(status, "warn", page.emptyStatus);
      setVerdict(verdictCard, { state: "neutral", title: t.dns.emptyTitle, body: page.emptyBody, actions: [{ label: t.tryAgain, onClick: () => void run() }] });
      return;
    }
    renderTiles(results, resolvers.map((r, idx) => ({
      label: fill(t.dns.resolverTile, { n: idx + 1 }),
      value: r.ip,
      hint: [operatorName(r, t), r.geo, fill(t.dns.seen, { n: r.hits })].filter(Boolean).join(" · "),
      copy: true,
    })), t);
    if (dnsVisibility(resolvers) === "maybe_encrypted") {
      setRunState(root, "neutral");
      setStatus(status, "ok", page.foundStatus);
      setVerdict(verdictCard, { state: "neutral", title: t.dns.publicTitle, body: t.dns.publicBody, history: { tool: "dns", results: { dns: "unknown" }, vpnMatch: null } });
    } else {
      setRunState(root, "warn");
      setStatus(status, "warn", page.foundStatus);
      setVerdict(verdictCard, {
        state: "warn",
        title: t.dns.leakTitle,
        history: { tool: "dns", results: { dns: "warn" }, vpnMatch: null },
        body: page.foundBody,
        actions: [{ label: t.getVeritas, href: "/downloads", primary: true }],
      });
    }
  } catch (err) {
    const message = describeCheckError(err, copy);
    results.classList.remove("is-loading");
    results.replaceChildren();
    setRunState(root, "bad");
    setStatus(status, "bad", message);
    setVerdict(verdictCard, {
      state: "bad",
      title: t.errorTitle,
      body: message,
      actions: [{ label: t.tryAgain, primary: true, onClick: () => void run() }],
    });
  } finally {
    hideSteps(steps);
    setCheckBusy(btn, false);
  }
}

btn?.addEventListener("click", () => void run());
