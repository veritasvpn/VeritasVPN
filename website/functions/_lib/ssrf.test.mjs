import assert from "node:assert/strict";
import test from "node:test";
import {
  isBlockedIp,
  validatePublicUrl,
  resolveAndValidateHost,
  safeFetchHtml,
  SITE_CHECK_USER_AGENT,
} from "./ssrf.js";

test("isBlockedIp blocks every reserved/private IPv4 range and allows public IPv4", () => {
  const blocked = [
    "0.0.0.0", "0.255.255.255",
    "10.0.0.1", "10.255.255.255",
    "100.64.0.1", "100.127.255.254",
    "127.0.0.1", "127.255.255.254",
    "169.254.0.1", "169.254.169.254",
    "172.16.0.1", "172.31.255.254",
    "192.0.0.1", "192.0.2.1", "192.88.99.1", "192.168.1.1",
    "198.18.0.1", "198.19.255.254",
    "198.51.100.23", "203.0.113.10",
    "224.0.0.1", "239.255.255.255",
    "240.0.0.1", "255.255.255.255",
  ];
  for (const ip of blocked) {
    assert.equal(isBlockedIp(ip), true, ip + " should be blocked");
  }
  const allowed = [
    "1.1.1.1", "8.8.8.8", "93.184.216.34",
    "100.63.255.255", "100.128.0.1",
    "172.15.255.255", "172.32.0.1",
    "192.169.0.1", "198.20.0.1",
  ];
  for (const ip of allowed) {
    assert.equal(isBlockedIp(ip), false, ip + " should be allowed");
  }
});

test("isBlockedIp blocks every reserved/private IPv6 range and checks embedded IPv4", () => {
  const blocked = [
    "::", "::1",
    "::ffff:127.0.0.1", "::ffff:169.254.169.254", "::ffff:10.0.0.1", "::ffff:7f00:1",
    "64:ff9b::10.0.0.1", "64:ff9b::169.254.169.254",
    "100::1",
    "2001::1", "2001:db8::1",
    "2002:7f00:0001::1", "2002:0a00:0001::1", "2002:a9fe:a9fe::1",
    "fc00::1", "fd12:3456:789a::1",
    "fe80::1", "febf::1",
    "ff02::1", "ffff::1",
    "not-an-ip", "",
  ];
  for (const ip of blocked) {
    assert.equal(isBlockedIp(ip), true, ip + " should be blocked");
  }
  const allowed = [
    "2606:2800:220:1:248:1893:25c8:1946",
    "2606:4700:4700::1111",
    "::ffff:93.184.216.34",
    "64:ff9b::93.184.216.34",
    "2002:5db8:d822::1", // 93.184.216.34 in 6to4
  ];
  for (const ip of allowed) {
    assert.equal(isBlockedIp(ip), false, ip + " should be allowed");
  }
});

test("validatePublicUrl refuses IP literals in every spelling, bad schemes, creds, non-standard ports, and long URLs", () => {
  const bad = [
    "", "not a url",
    "ftp://example.com/", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi",
    "https://user:pass@example.com/", "https://user@example.com/",
    "https://example.com:8080/", "http://example.com:22/",
    "https://example.com/" + "a".repeat(2050),
    // IP literals: dotted, decimal, hex, octal, short, IPv6, IPv4-mapped IPv6
    "http://127.0.0.1/", "https://8.8.8.8/", "http://2130706433/",
    "http://0x7f000001/", "http://0x7f.0.0.1/", "http://0177.0.0.1/",
    "http://127.1/", "http://10.1/",
    "http://[::1]/", "http://[::ffff:127.0.0.1]/", "https://[2606:4700:4700::1111]/",
    // Local, reserved, single-label, and own domains
    "http://localhost/", "https://sub.localhost/",
    "http://intranet/", "https://printer.local/",
    "http://metadata.google.internal/", "http://router.home.arpa/",
    "http://1.0.0.127.in-addr.arpa/",
    "https://veritasvpn.cloud/", "https://api.veritasvpn.cloud/",
    "https://btcpay-mainnet.veritasvpn.cloud/", "https://veritasvpn.cloud./",
    "https://veritasvpn.pages.dev/", "https://preview.veritasvpn.pages.dev/",
  ];
  for (const raw of bad) {
    assert.throws(() => validatePublicUrl(raw), /./, raw + " should be rejected");
  }

  // Valid URLs (including ports 80/443 and IDN → punycode)
  assert.equal(validatePublicUrl("https://example.com/path").hostname, "example.com");
  assert.equal(validatePublicUrl("http://example.com:80/").hostname, "example.com");
  assert.equal(validatePublicUrl("https://example.com:443/").hostname, "example.com");
  assert.equal(validatePublicUrl("https://münchen.de/").hostname, "xn--mnchen-3ya.de");
});

function mockDoh(recordsByHost) {
  return async (url) => {
    const u = new URL(url);
    if (u.hostname === "cloudflare-dns.com") {
      const name = u.searchParams.get("name");
      const type = u.searchParams.get("type");
      const entry = recordsByHost[name] || {};
      const Answer = entry[type] || [];
      return new Response(JSON.stringify({ Status: 0, Answer }), {
        status: 200,
        headers: { "Content-Type": "application/dns-json" },
      });
    }
    throw new Error("Unexpected URL: " + url);
  };
}

test("resolveAndValidateHost refuses private answers, CNAME to private/own, and empty answers", async () => {
  await assert.rejects(
    () => resolveAndValidateHost("private.example", {
      fetchImpl: mockDoh({ "private.example": { A: [{ type: 1, data: "10.0.0.5" }] } }),
    }),
    /private, local, or reserved/
  );

  // Mixed answers: one public, one private -> refused
  await assert.rejects(
    () => resolveAndValidateHost("mixed.example", {
      fetchImpl: mockDoh({
        "mixed.example": {
          A: [{ type: 1, data: "93.184.216.34" }, { type: 1, data: "169.254.169.254" }],
        },
      }),
    }),
    /private, local, or reserved/
  );

  // CNAME to internal/own hostname -> refused
  await assert.rejects(
    () => resolveAndValidateHost("cname-bad.example", {
      fetchImpl: mockDoh({
        "cname-bad.example": {
          A: [
            { type: 5, data: "metadata.google.internal." },
            { type: 1, data: "93.184.216.34" },
          ],
        },
      }),
    }),
    /private, local, or reserved/
  );

  await assert.rejects(
    () => resolveAndValidateHost("cname-own.example", {
      fetchImpl: mockDoh({
        "cname-own.example": {
          A: [{ type: 5, data: "api.veritasvpn.cloud." }, { type: 1, data: "93.184.216.34" }],
        },
      }),
    }),
    /private, local, or reserved/
  );

  // No DNS answer -> refused
  await assert.rejects(
    () => resolveAndValidateHost("missing.example", { fetchImpl: mockDoh({}) }),
    /could not be resolved/
  );

  // Public A + AAAA -> allowed
  const ips = await resolveAndValidateHost("public.example", {
    fetchImpl: mockDoh({
      "public.example": {
        A: [{ type: 1, data: "93.184.216.34" }],
        AAAA: [{ type: 28, data: "2606:2800:220:1:248:1893:25c8:1946" }],
      },
    }),
  });
  assert.deepEqual(ips, ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"]);
});

test("safeFetchHtml blocks redirect to private IP or own domain and caps redirect hops at 3", async () => {
  const doh = {
    "start.example": { A: [{ type: 1, data: "93.184.216.34" }] },
    "hop1.example": { A: [{ type: 1, data: "93.184.216.34" }] },
    "hop2.example": { A: [{ type: 1, data: "93.184.216.34" }] },
    "hop3.example": { A: [{ type: 1, data: "93.184.216.34" }] },
    "hop4.example": { A: [{ type: 1, data: "93.184.216.34" }] },
    "rebind.example": { A: [{ type: 1, data: "127.0.0.1" }] },
  };

  // Redirect to private IP literal
  await assert.rejects(
    () => safeFetchHtml("https://start.example/", {
      fetchImpl: async (url) => {
        if (url.startsWith("https://cloudflare-dns.com/")) return mockDoh(doh)(url);
        return new Response(null, { status: 302, headers: { Location: "http://169.254.169.254/latest/meta-data/" } });
      },
    }),
    /private, local, (?:and|or) reserved/i
  );

  // Redirect to hostname resolving to private IP
  await assert.rejects(
    () => safeFetchHtml("https://start.example/", {
      fetchImpl: async (url) => {
        if (url.startsWith("https://cloudflare-dns.com/")) return mockDoh(doh)(url);
        return new Response(null, { status: 302, headers: { Location: "https://rebind.example/" } });
      },
    }),
    /private, local, (?:and|or) reserved/i
  );

  // Redirect to own domain
  await assert.rejects(
    () => safeFetchHtml("https://start.example/", {
      fetchImpl: async (url) => {
        if (url.startsWith("https://cloudflare-dns.com/")) return mockDoh(doh)(url);
        return new Response(null, { status: 301, headers: { Location: "https://api.veritasvpn.cloud/health" } });
      },
    }),
    /VeritasVPN/i
  );

  // Too many redirects (>3)
  await assert.rejects(
    () => safeFetchHtml("https://start.example/", {
      fetchImpl: async (url) => {
        if (url.startsWith("https://cloudflare-dns.com/")) return mockDoh(doh)(url);
        const next = {
          "https://start.example/": "https://hop1.example/",
          "https://hop1.example/": "https://hop2.example/",
          "https://hop2.example/": "https://hop3.example/",
          "https://hop3.example/": "https://hop4.example/",
        }[url];
        return new Response(null, { status: 302, headers: { Location: next } });
      },
    }),
    /redirected too many times/i
  );
});

test("safeFetchHtml cuts oversized HTML body at maxBytes, checks headers, and handles timeout", async () => {
  const doh = { "big.example": { A: [{ type: 1, data: "93.184.216.34" }] } };
  let seenUA = "";
  let seenAccept = "";
  let cancelled = false;

  const res = await safeFetchHtml("https://big.example/", {
    maxBytes: 1024,
    fetchImpl: async (url, init) => {
      if (url.startsWith("https://cloudflare-dns.com/")) return mockDoh(doh)(url);
      seenUA = init.headers["User-Agent"];
      seenAccept = init.headers["Accept"];
      let sent = 0;
      const stream = new ReadableStream({
        pull(controller) {
          if (sent >= 5) { controller.close(); return; }
          sent++;
          controller.enqueue(new TextEncoder().encode("x".repeat(512)));
        },
        cancel() { cancelled = true; },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    },
  });

  assert.equal(seenUA, SITE_CHECK_USER_AGENT);
  assert.equal(seenAccept, "text/html");
  assert.equal(res.isHtml, true);
  assert.equal(res.truncated, true);
  assert.equal(res.html.length, 1024);
  assert.equal(cancelled, true);

  // Non-HTML response is not parsed
  const pdf = await safeFetchHtml("https://big.example/file.pdf", {
    fetchImpl: async (url) => {
      if (url.startsWith("https://cloudflare-dns.com/")) return mockDoh(doh)(url);
      return new Response("binary", { status: 200, headers: { "Content-Type": "application/pdf" } });
    },
  });
  assert.equal(pdf.isHtml, false);
  assert.equal(pdf.html, "");

  // Timeout -> 504
  await assert.rejects(
    () => safeFetchHtml("https://big.example/slow", {
      totalTimeoutMs: 40,
      fetchImpl: async (url, init) => {
        if (url.startsWith("https://cloudflare-dns.com/")) return mockDoh(doh)(url);
        return new Promise((_, reject) => {
          const timer = setTimeout(() => reject(new Error("expected abort")), 5000);
          init.signal.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(init.signal.reason || new DOMException("Aborted", "AbortError"));
          }, { once: true });
        });
      },
    }),
    (err) => err.status === 504 && /too long/i.test(err.message)
  );
});
