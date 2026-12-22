import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const en = readFileSync(new URL("../pay-stablecoin.html", import.meta.url), "utf8");
const es = readFileSync(new URL("../es/pay-stablecoin.html", import.meta.url), "utf8");
const account = readFileSync(new URL("../account/js/account-app-v4.js", import.meta.url), "utf8");
const billing = readFileSync(new URL("./billing.js", import.meta.url), "utf8");

test("stablecoin explainer pages exist in EN and ES with matching structure", () => {
  assert.match(en, /<html lang="en">/);
  assert.match(es, /<html lang="es">/);
  assert.equal((en.match(/<h2>/g) || []).length, (es.match(/<h2>/g) || []).length);
  for (const html of [en, es]) {
    assert.match(html, /href="\/\?signin=1"/);
    assert.match(html, /href="\/account\/#\/subscription"/);
    assert.doesNotMatch(html, /<form|<input|<textarea/i);
    assert.doesNotMatch(html, /style="/);
    assert.doesNotMatch(html, /<script(?![^>]*src=)(?![^>]*application\/ld\+json)/i);
  }
  assert.match(en, /hreflang="es" href="https:\/\/veritasvpn\.cloud\/es\/pay-stablecoin"/);
  assert.match(es, /hreflang="en" href="https:\/\/veritasvpn\.cloud\/pay-stablecoin"/);
});

test("Spanish explainer navigation and footer are in Spanish", () => {
  assert.match(es, />Aprender</);
  assert.match(es, /Todos los derechos reservados/);
  assert.doesNotMatch(es, /All rights reserved/);
});

test("account waitlist uses the billing waitlist API and plain sentences", () => {
  assert.match(billing, /\/api\/v1\/billing\/waitlist/);
  assert.match(billing, /method: 'DELETE'/);
  // B2c: account strings live in the language copy files.
  const accountCopyEn = readFileSync(new URL("./account-copy.en.js", import.meta.url), "utf8");
  assert.match(accountCopyEn, /You can pay with USDC or USDT now/);
  assert.match(accountCopyEn, /USDC and USDT checkout is now open\./);
});

test("stablecoin explainer pages describe the live USDC and USDT checkout, not a waitlist", () => {
  for (const html of [en, es]) {
    assert.doesNotMatch(html, /not open yet|waitlist|todav[ií]a no est[aá] abierto|lista de espera/i);
    assert.match(html, /MoonPay Commerce/);
    assert.match(html, /Solana/);
  }
  assert.match(en, /\$3 USD for 30 days/);
  assert.match(en, /\$30 USD for 365 days/);
  assert.match(en, /does not renew automatically/);
  assert.match(en, /href="\/terms"/);
  assert.match(es, /\$3 USD por 30 días/);
  assert.match(es, /\$30 USD por 365 días/);
  assert.match(es, /No se renueva automáticamente/);
  assert.match(es, /href="\/es\/terms"/);
});

test("check hubs count ten free checks in EN and ES", () => {
  const hubEn = readFileSync(new URL("../check/index.html", import.meta.url), "utf8");
  const hubEs = readFileSync(new URL("../es/check/index.html", import.meta.url), "utf8");
  const tools = ["report", "ip", "dns", "vpn", "wifi", "browser", "breach", "phishing", "site", "history"];
  for (const tool of tools) {
    assert.match(hubEn, new RegExp('href="/check/' + tool + '"'), tool);
    assert.match(hubEs, new RegExp('href="/es/check/' + tool + '"'), "es/" + tool);
  }
  assert.match(hubEn, /Ten free checks/);
  assert.match(hubEn, /<span>10<\/span><small>checks<\/small>/);
  assert.match(hubEs, /Diez pruebas gratuitas/);
  assert.match(hubEs, /<span>10<\/span><small>pruebas<\/small>/);
  for (const html of [hubEn, hubEs]) assert.doesNotMatch(html, /Eight free checks|Ocho pruebas|<span>8<\/span>/);
});

test("Spanish check pages link Spanish Learn guides where a Spanish version exists", () => {
  const esFor = {
    "what-is-dns-leak": "que-es-una-fuga-dns",
    "what-is-webrtc-leak": "que-es-una-fuga-webrtc",
    "is-public-wifi-safe": "es-seguro-el-wifi-publico",
    "vpn-logging-explained": "politica-sin-registros-vpn",
  };
  for (const page of ["index", "ip", "dns", "vpn", "wifi", "browser", "breach", "phishing", "site", "report", "history"]) {
    const html = readFileSync(new URL("../es/check/" + page + ".html", import.meta.url), "utf8");
    for (const [enSlug, esSlug] of Object.entries(esFor)) {
      assert.equal(html.includes('href="/learn/' + enSlug + '"'), false, "/es/check/" + page + " links English /learn/" + enSlug);
      if (html.includes('href="/es/learn/' + esSlug + '"')) {
        readFileSync(new URL("../es/learn/" + esSlug + ".html", import.meta.url), "utf8");
      }
    }
  }
  const dns = readFileSync(new URL("../es/check/dns.html", import.meta.url), "utf8");
  assert.match(dns, /href="\/es\/learn\/que-es-una-fuga-dns"/);
});

test("account Subscription section no longer offers the stablecoin waitlist now that checkout is live", () => {
  const accountCopyEs = readFileSync(new URL("./account-copy.es.js", import.meta.url), "utf8");
  for (const copy of [readFileSync(new URL("./account-copy.en.js", import.meta.url), "utf8"), accountCopyEs]) {
    assert.doesNotMatch(copy, /not open yet\. Join the waitlist|aún no está abierto\. Únete|Tell me when USDC and USDT checkout opens|Avísame cuando se abra/);
  }
  assert.match(account, /if \(waitlistError \|\| !waitlistState\?\.joined\) return '';/);
  assert.doesNotMatch(account, /data-action="waitlist-join"/);
  assert.match(account, /data-action="waitlist-leave"/);
  // The billing waitlist API contract is unchanged.
  assert.match(billing, /\/api\/v1\/billing\/waitlist/);
});

test("privacy policy describes the waitlist in the past tense now that checkout is open", () => {
  const privacy = readFileSync(new URL("../privacy.html", import.meta.url), "utf8").replace(/\s+/g, " ");
  assert.doesNotMatch(privacy, /If you join the stablecoin waitlist|tell you when USDC and USDT checkout opens/);
  assert.match(privacy, /If you joined the stablecoin waitlist before USDC and USDT checkout opened/);
});

test("scanner ring on the check hubs shows ten dots and ten labels in EN and ES", () => {
  const expected = {
    "../check/index.html": ["Report", "IP", "DNS", "VPN", "Wi-Fi", "Browser", "Site", "History", "Phishing", "Breach"],
    "../es/check/index.html": ["Informe", "IP", "DNS", "VPN", "Wi-Fi", "Navegador", "Sitio", "Historial", "Phishing", "Filtración"],
  };
  for (const [file, labels] of Object.entries(expected)) {
    const html = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.equal((html.match(/class="hub-dot hub-dot-\d+"/g) || []).length, 10, file);
    const ring = html.match(/<g class="hub-ring-labels">([\s\S]*?)<\/g>/)[1];
    const found = [...ring.matchAll(/<text [^>]*>([^<]+)<\/text>/g)].map((m) => m[1]);
    assert.deepEqual(found, labels, file);
  }
  const css = readFileSync(new URL("../css/check-hub.css", import.meta.url), "utf8");
  assert.match(css, /\.hub-dot-10 \{ animation-delay: 3\.6s; \}/);
});

test("Spanish check and Learn pages link the Spanish DNS and Wi-Fi guides", () => {
  const dns = readFileSync(new URL("../es/check/dns.html", import.meta.url), "utf8");
  const wifi = readFileSync(new URL("../es/check/wifi.html", import.meta.url), "utf8");
  assert.match(dns, /href="\/es\/learn\/que-es-dns"/);
  assert.match(wifi, /href="\/es\/learn\/como-proteger-tu-wifi"/);
  const pairs = [["what-is-dns", "que-es-dns"], ["how-to-secure-your-wifi", "como-proteger-tu-wifi"]];
  for (const [enSlug, esSlug] of pairs) {
    const en = readFileSync(new URL("../learn/" + enSlug + ".html", import.meta.url), "utf8");
    const es = readFileSync(new URL("../es/learn/" + esSlug + ".html", import.meta.url), "utf8");
    assert.match(es, /<html lang="es">/);
    assert.ok(en.includes(`hreflang="es" href="https:\/\/veritasvpn.cloud\/es\/learn\/${esSlug}"`), enSlug);
    assert.ok(es.includes(`hreflang="en" href="https:\/\/veritasvpn.cloud\/learn\/${enSlug}"`), esSlug);
    assert.ok(readFileSync(new URL("../es/learn/index.html", import.meta.url), "utf8").includes(`href="\/es\/learn\/${esSlug}"`), esSlug);
  }
});
