import {
  setStatus,
  setCheckBusy,
  setOutcome,
  showResultSkeletons,
  clearResults,
  addResult,
  checkCopy,
  describeCheckError,
  fetchJson,
} from "/js/check-common.js";

const status = document.getElementById("status");
const results = document.getElementById("results");
const outcome = document.getElementById("outcome");
const btn = document.getElementById("runCheck");

async function probeOnce(baseUrl, n) {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 8000);
  try {
    const url = `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}_=${Date.now()}-${n}`;
    const res = await fetch(url, {
      signal: ctrl.signal,
      cache: "no-store",
      mode: "cors",
      redirect: "follow",
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

async function run() {
  if (!btn) return;
  const copy = checkCopy();
  const page = copy.dnsPage;
  setCheckBusy(btn, true, page.busy);
  setOutcome(outcome, null);
  showResultSkeletons(results, 6);
  setStatus(status, "running", page.starting);
  try {
    const session = await fetchJson("/api/check/dns/session", { method: "POST" });
    const count = session.probes || 6;
    const baseUrl = session.probeUrl || "https://edns.ip-api.com/json";
    const answers = [];
    for (let i = 0; i < count; i += 1) {
      setStatus(status, "running", page.probing, { progress: i, total: count });
      answers.push(await probeOnce(baseUrl, i));
      setStatus(status, "running", page.probing, { progress: i + 1, total: count });
    }
    const resolverMap = new Map();
    for (const ans of answers) {
      const dns = ans && ans.dns;
      const ip = dns && dns.ip;
      if (!ip) continue;
      const geo = dns.geo || "";
      if (!resolverMap.has(ip)) resolverMap.set(ip, { ip, geo, hits: 0 });
      resolverMap.get(ip).hits += 1;
    }
    const resolvers = [...resolverMap.values()].sort((a, b) => b.hits - a.hits);
    clearResults(results);
    if (!resolvers.length) {
      setStatus(status, "warn", page.emptyStatus);
      addResult(results, page.labels.session, session.sessionId);
      addResult(results, page.labels.notice, session.notice || "");
      setOutcome(outcome, { state: "warn", title: page.emptyTitle, body: page.emptyBody });
      return;
    }
    resolvers.forEach((r, idx) => {
      addResult(
        results,
        `${page.labels.resolver} ${idx + 1}`,
        `${r.ip}${r.geo ? ` (${r.geo})` : ""} · ${page.seen} ${r.hits}×`
      );
    });
    addResult(results, page.labels.session, session.sessionId);
    addResult(results, page.labels.method, session.notice || session.provider);
    setStatus(status, "warn", page.foundStatus);
    setOutcome(outcome, { state: "warn", title: page.foundTitle, body: page.foundBody });
  } catch (err) {
    clearResults(results);
    const message = describeCheckError(err, copy);
    setStatus(status, "bad", message);
    setOutcome(outcome, {
      state: "bad",
      title: copy.verdicts.cant_tell.title,
      body: message,
    });
  } finally {
    setCheckBusy(btn, false);
  }
}

btn?.addEventListener("click", () => void run());
