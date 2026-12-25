// Unit tests for the local password and passphrase generator (item 13).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  generatePassword, generatePassphrase, randomInt, charsetFor, passwordEntropy, strengthLevel, crackTimeText, LIMITS, SETS,
} from "./check-password.js";
import { WORDS } from "./passphrase-words.js";

test("source never uses Math.random and relies on crypto.getRandomValues", () => {
  for (const f of ["check-password.js", "check-clean-link.js", "check-photo-metadata.js", "check-travel.js"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.equal(src.includes("Math.random"), false, f);
    assert.equal(/\bfetch\s*\(|XMLHttpRequest|sendBeacon/.test(src), false, f + " makes no network requests");
  }
  assert.match(readFileSync(new URL("check-password.js", import.meta.url), "utf8"), /crypto\.getRandomValues|getRandomValues/);
});

test("passwords have the requested length and only characters from the chosen sets", () => {
  for (const length of [4, 8, 20, 64, 128]) {
    const r = generatePassword({ length, lower: true, upper: true, digits: true, symbols: true });
    assert.equal(r.value.length, length);
    const pool = SETS.lower + SETS.upper + SETS.digits + SETS.symbols;
    assert.ok([...r.value].every((c) => pool.includes(c)));
  }
  const digitsOnly = generatePassword({ length: 12, digits: true });
  assert.match(digitsOnly.value, /^[2-9]+$/);
});

test("length is clamped and at least one set is required", () => {
  assert.equal(generatePassword({ length: 1, lower: true }).value.length, LIMITS.minLength);
  assert.equal(generatePassword({ length: 999, lower: true }).value.length, LIMITS.maxLength);
  assert.throws(() => generatePassword({ length: 10 }), (e) => e.message === "no-charset");
});

test("every chosen set appears at least once", () => {
  for (let i = 0; i < 50; i++) {
    const v = generatePassword({ length: 8, lower: true, upper: true, digits: true, symbols: true }).value;
    assert.match(v, /[a-z]/); assert.match(v, /[A-Z]/); assert.match(v, /[0-9]/);
    assert.ok([...v].some((c) => SETS.symbols.includes(c)));
  }
});

test("look-alike characters are avoided by default and allowed when asked", () => {
  assert.equal(charsetFor({ lower: true, upper: true, digits: true }).chars.includes("l"), false);
  assert.equal(charsetFor({ lower: true, upper: true, digits: true, avoidAmbiguous: false }).chars.includes("l"), true);
  for (let i = 0; i < 30; i++) assert.doesNotMatch(generatePassword({ length: 64, lower: true, upper: true, digits: true }).value, /[lIO01]/);
});

test("rejection sampling discards out-of-range draws", () => {
  // max = 3: limit is 2^32 - 1, so 0xFFFFFFFF is rejected. Feed it first, then a valid draw.
  const draws = [0xffffffff, 4];
  const rng = (buf) => { const v = draws.shift(); buf[0] = v >>> 24; buf[1] = (v >>> 16) & 255; buf[2] = (v >>> 8) & 255; buf[3] = v & 255; return buf; };
  assert.equal(randomInt(3, rng), 1);
  assert.equal(draws.length, 0);
  assert.throws(() => randomInt(0), /bad-range/);
});

test("generated passwords are not repeated", () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) seen.add(generatePassword({ length: 20, lower: true, upper: true, digits: true }).value);
  assert.equal(seen.size, 200);
});

test("entropy is length times log2 of the pool size, and strength buckets follow bits", () => {
  const r = generatePassword({ length: 20, lower: true });
  assert.ok(Math.abs(r.entropy - passwordEntropy(20, r.poolSize)) < 1e-9);
  assert.equal(strengthLevel(30), "weak");
  assert.equal(strengthLevel(50), "fair");
  assert.equal(strengthLevel(70), "strong");
  assert.equal(strengthLevel(90), "very-strong");
  assert.equal(strengthLevel(128), "excellent");
  assert.match(crackTimeText(20), /second|minute|hour|instantly/);
  assert.equal(crackTimeText(200), "billions of years");
  assert.equal(crackTimeText(200, "es"), "miles de millones de años");
});

test("word list is large, unique and lowercase", () => {
  assert.ok(WORDS.length >= 3000, "word list has " + WORDS.length + " words");
  assert.equal(new Set(WORDS).size, WORDS.length);
  assert.ok(WORDS.every((w) => /^[a-z]+$/.test(w)));
});

test("passphrases join random words with the chosen separator and report entropy", () => {
  const r = generatePassphrase({ words: 6, separator: "-" });
  const parts = r.value.split("-");
  assert.equal(parts.length, 6);
  assert.ok(parts.every((w) => WORDS.includes(w)));
  assert.ok(Math.abs(r.entropy - 6 * Math.log2(WORDS.length)) < 1e-9);
  const spaced = generatePassphrase({ words: 4, separator: " ", capitalize: true, addDigit: true });
  const p = spaced.value.split(" ");
  assert.equal(p.length, 5);
  assert.ok(p.slice(0, 4).every((w) => /^[A-Z][a-z]+$/.test(w)));
  assert.match(p[4], /^[0-9]$/);
  assert.equal(generatePassphrase({ words: 1 }).words, LIMITS.minWords);
  assert.equal(generatePassphrase({ words: 50 }).words, LIMITS.maxWords);
});
