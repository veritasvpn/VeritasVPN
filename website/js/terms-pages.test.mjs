import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const en = readFileSync(new URL('../terms.html', import.meta.url), 'utf8');
const es = readFileSync(new URL('../es/terms.html', import.meta.url), 'utf8');
const flat = (s) => s.replace(/\s+/g, ' ');
const sitemap = readFileSync(new URL('../sitemap.xml', import.meta.url), 'utf8');

function sectionNumbers(html) {
  return [...html.matchAll(/<h2>(\d+)\./g)].map((m) => Number(m[1]));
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

test('B4b Terms do not add stablecoin legal text (gated to B10/B12)', () => {
  for (const doc of [en, es]) {
    assert.ok(!/\b(USDC|USDT|MoonPay|Solana|stablecoin)/i.test(doc));
  }
});
