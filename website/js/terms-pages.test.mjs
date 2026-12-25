import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const en = readFileSync(new URL('../terms.html', import.meta.url), 'utf8');
const es = readFileSync(new URL('../es/terms.html', import.meta.url), 'utf8');
const flat = (s) => s.replace(/\s+/g, ' ');
const sitemap = readFileSync(new URL('../sitemap.xml', import.meta.url), 'utf8');

function sectionNumbers(html) {
  return [...html.matchAll(/<h2(?: id="[^"]*")?>(\d+)\./g)].map((m) => Number(m[1]));
}

test('EN and ES Terms exist with identical 1..16 numbering and bidirectional hreflang', () => {
  const expected = Array.from({ length: 16 }, (_, i) => i + 1);
  assert.deepEqual(sectionNumbers(en), expected);
  assert.deepEqual(sectionNumbers(es), expected);

  for (const doc of [en, es]) {
    assert.ok(doc.includes('rel="alternate" hreflang="en" href="https://veritasvpn.cloud/terms"'));
    assert.ok(doc.includes('rel="alternate" hreflang="es" href="https://veritasvpn.cloud/es/terms"'));
    assert.ok(doc.includes('rel="alternate" hreflang="x-default" href="https://veritasvpn.cloud/terms"'));
    assert.ok(doc.includes('Asunción, Paraguay'));
    assert.ok(doc.includes('contact@veritasvpn.cloud'));
  }
  assert.ok(en.includes('href="/es/terms"'));
  assert.ok(es.includes('href="/terms"'));
  assert.ok(sitemap.includes('<loc>https://veritasvpn.cloud/es/terms</loc>'));
});

test('both Terms versions carry the governing-language clause and early-renewal 730-day rule', () => {
  assert.ok(en.includes('If the English and Spanish versions of these Terms differ, the English version applies.'));
  assert.ok(es.includes('Si la versión en inglés y la versión en español de estos Términos difieren, prevalece la versión en inglés.'));

  assert.ok(!en.includes('after the current one is marked to end, or after it expires'));
  assert.ok(en.includes('730 days'));
  assert.ok(es.includes('730 días'));
  assert.ok(flat(en).includes('Google can bill you again'));
  assert.ok(flat(es).includes('Google puede volver a cobrarte'));
});

function h3s(html) {
  return [...html.matchAll(/<h3>([^<]+)<\/h3>/g)].map((m) => m[1]);
}

function stablecoinPart(html, heading) {
  const start = html.indexOf(`<h3>${heading}</h3>`);
  assert.ok(start > 0, `missing heading: ${heading}`);
  const end = html.indexOf('<h3>Google Play</h3>', start);
  assert.ok(end > start);
  return flat(html.slice(start, end));
}

test('B10 Terms add the USDC and USDT part in EN and ES with the same structure', () => {
  assert.deepEqual(h3s(en), [
    'Bitcoin (website, Linux app, and Android installed outside Google Play)',
    'USDC and USDT (website and Linux app)',
    'Google Play',
    'Free trial',
  ]);
  assert.deepEqual(h3s(es), [
    'Bitcoin (sitio web, aplicación de Linux y Android instalado fuera de Google Play)',
    'USDC y USDT (sitio web y aplicación de Linux)',
    'Google Play',
    'Prueba gratuita',
  ]);
  const enPart = en.slice(en.indexOf('<h3>USDC and USDT (website and Linux app)</h3>'), en.indexOf('<h3>Google Play</h3>'));
  const esPart = es.slice(es.indexOf('<h3>USDC y USDT (sitio web y aplicación de Linux)</h3>'), es.indexOf('<h3>Google Play</h3>'));
  assert.equal((enPart.match(/<p>/g) || []).length, 4);
  assert.equal((esPart.match(/<p>/g) || []).length, 4);
  assert.ok(flat(en).includes('There are three ways to pay: Bitcoin, USDC or USDT, and Google Play.'));
  assert.ok(flat(es).includes('Hay tres formas de pagar: Bitcoin, USDC o USDT, y Google Play.'));
});

test('B10 EN Terms cover every stablecoin point from the plan', () => {
  const part = stablecoinPart(en, 'USDC and USDT (website and Linux app)');
  for (const text of [
    'processed by MoonPay Commerce',
    'USD 3 for 30 days, paid as 3 USDC or 3 USDT',
    'USD 30 for 365 days, paid as 30 USDC or 30 USDT',
    'Payment is prepaid. It does not renew by itself.',
    'The new time is added after your current end date.',
    '730 days',
    'A confirmed USDC or USDT payment is final. We do not refund it.',
    'If you pay more than the price, your Premium time is added once.',
    'not refunded automatically',
    'contact@veritasvpn.cloud',
    'A partial payment does not start Premium. Pay the rest on the same page.',
    'wrong network or in the wrong token may be lost and is not refunded',
    'Token issuers can freeze tokens, which we do not control.',
    'never offered in the Google Play app',
  ]) {
    assert.ok(part.includes(text), `EN stablecoin part missing: ${text}`);
  }
});

test('B10 ES Terms cover every stablecoin point, with the exact overpayment sentence', () => {
  const part = stablecoinPart(es, 'USDC y USDT (sitio web y aplicación de Linux)');
  for (const text of [
    'procesado por MoonPay Commerce',
    'USD 3 por 30 días, pagado como 3 USDC o 3 USDT',
    'USD 30 por 365 días, pagado como 30 USDC o 30 USDT',
    'El pago es por adelantado. No se renueva solo.',
    'El tiempo nuevo se añade después de tu fecha de finalización actual.',
    '730 días',
    'Un pago confirmado en USDC o USDT es definitivo. No lo reembolsamos.',
    'Si pagas más del precio, tu tiempo Premium se añade una sola vez; el importe extra no se reembolsa automáticamente y puedes escribirnos a',
    'Un pago parcial no activa Premium. Paga el resto en la misma página.',
    'red equivocada o en el token equivocado puede perderse y no se reembolsa',
    'Los emisores de los tokens pueden congelar tokens, algo que no controlamos.',
    'nunca se ofrece en la aplicación de Google Play',
  ]) {
    assert.ok(part.includes(text), `ES stablecoin part missing: ${text}`);
  }
});
