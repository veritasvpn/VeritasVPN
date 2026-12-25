// Unit tests for the tracking-link cleaner (item 12).
import test from "node:test";
import assert from "node:assert/strict";
import { cleanLink, isTrackingParam, unwrapRedirect } from "./check-clean-link.js";

test("removes utm tags and click IDs and keeps functional parameters", () => {
  const r = cleanLink("https://example.com/article?utm_source=news&id=42&utm_medium=email&fbclid=abc&gclid=xyz&page=2");
  assert.equal(r.ok, true);
  assert.equal(r.url, "https://example.com/article?id=42&page=2");
  assert.deepEqual(r.removed.map((p) => p.name), ["utm_source", "utm_medium", "fbclid", "gclid"]);
});

test("removes dclid, msclkid, mc_eid, igshid, ttclid, _hsenc and yclid", () => {
  const r = cleanLink("https://example.com/?dclid=1&msclkid=2&mc_eid=3&igshid=4&ttclid=5&_hsenc=6&yclid=7&keep=1");
  assert.equal(r.url, "https://example.com/?keep=1");
  assert.equal(r.removed.length, 7);
});

test("removes share ids on YouTube and Spotify but keeps si elsewhere", () => {
  assert.equal(cleanLink("https://youtu.be/dQw4w9WgXcQ?si=AbCdEf").url, "https://youtu.be/dQw4w9WgXcQ");
  assert.equal(cleanLink("https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=xyz&feature=share").url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(cleanLink("https://open.spotify.com/track/abc?si=123").url, "https://open.spotify.com/track/abc");
  assert.equal(cleanLink("https://example.com/?si=units").url, "https://example.com/?si=units");
});

test("removes Amazon ref tracking in the query and the path", () => {
  const r = cleanLink("https://www.amazon.com/Some-Product-Name/dp/B08N5WRWNW/ref=sr_1_3?keywords=thing&qid=123&sr=8-3&th=1");
  assert.equal(r.url, "https://www.amazon.com/Some-Product-Name/dp/B08N5WRWNW");
  assert.ok(r.removed.some((p) => p.name === "ref (path)"));
  assert.equal(cleanLink("https://example.com/ref=about").url, "https://example.com/ref=about");
  assert.equal(isTrackingParam("ref", "shop.example.com"), false);
});

test("unwraps Facebook, Google and Instagram redirect wrappers", () => {
  const fb = cleanLink("https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Fpage%3Futm_source%3Dfb%26a%3D1&h=AT0");
  assert.equal(fb.url, "https://example.com/page?a=1");
  assert.deepEqual(fb.unwrapped, ["l.facebook.com"]);
  const g = cleanLink("https://www.google.com/url?q=https://example.org/x%3Fgclid%3D1&sa=D&ved=2ah");
  assert.equal(g.url, "https://example.org/x");
  const ig = cleanLink("https://l.instagram.com/?u=https%3A%2F%2Fexample.net%2F%3Figshid%3Dzz&e=1");
  assert.equal(ig.url, "https://example.net/");
  assert.equal(unwrapRedirect(new URL("https://example.com/?u=https://evil.example")), null);
});

test("adds https when the scheme is missing and keeps fragments", () => {
  const r = cleanLink("example.com/docs?utm_campaign=x#section-2");
  assert.equal(r.url, "https://example.com/docs#section-2");
});

test("a clean link is reported unchanged", () => {
  const r = cleanLink("https://example.com/a?b=1");
  assert.equal(r.url, "https://example.com/a?b=1");
  assert.equal(r.removed.length, 0);
});

test("rejects empty, invalid and non-web input with reasons, not raw errors", () => {
  assert.deepEqual(cleanLink("   "), { ok: false, reason: "empty" });
  assert.equal(cleanLink("not a link").ok, false);
  assert.equal(cleanLink("javascript:alert(1)").reason, "scheme");
  assert.equal(cleanLink("mailto:a@example.com").reason, "scheme");
});
