// T20 domain check: input parsing, look-alikes, blocklist matching, page scan, and check() with a faked network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hostOf, registrable, lookalike, listed, scanHtml, scanCode, verdict, check, parseWhois } from "../src/domain.js";

test("hostOf takes links and bare names, refuses IPs and local names", () => {
  assert.equal(hostOf("https://Www.Pump.fun/coin/abc?x=1"), "www.pump.fun");
  assert.equal(hostOf("jup.ag"), "jup.ag");
  assert.equal(hostOf("http://127.0.0.1/"), null);
  assert.equal(hostOf("localhost"), null);
  assert.equal(hostOf("printer.local"), null);
  assert.equal(hostOf("javascript:alert(1)"), null);
  assert.equal(hostOf(""), null);
});

test("registrable handles two-level suffixes and hosting subdomains", () => {
  assert.equal(registrable("app.foo.co.uk"), "foo.co.uk");
  assert.equal(registrable("evil.vercel.app"), "evil.vercel.app");
  assert.equal(registrable("a.b.pump.fun"), "pump.fun");
});

test("lookalike catches common Solana phishing names and leaves the real ones", () => {
  for (const real of ["pump.fun", "www.pump.fun", "jup.ag", "raydium.io", "x.com", "phantom.app", "docs.meteora.ag"]) assert.equal(lookalike(real), null, real);
  assert.equal(lookalike("phant0m.app")?.brand, "phantom.app");
  assert.equal(lookalike("raydlum.io")?.brand, "raydium.io");
  assert.equal(lookalike("rnagiceden.io")?.brand, "magiceden.io");
  assert.equal(lookalike("dexscreener-claim.com")?.brand, "dexscreener.com");
  assert.equal(lookalike("solflare-airdrop.vercel.app")?.brand, "solflare.com");
  assert.ok(lookalike("xn--phntom-0ra.app"));
  assert.equal(lookalike("pumpp-fun.pages.dev")?.brand, "pump.fun");
  assert.equal(lookalike("pump.science"), null); // a real, different project: "pump" alone is too common to judge
  assert.equal(lookalike("google.com"), null);
  assert.equal(lookalike("edgekit.app"), null);
});

test("listed matches the domain or any parent", () => {
  const s = new Set(["scam.xyz"]);
  assert.equal(listed(s, "claim.scam.xyz"), "scam.xyz");
  assert.equal(listed(s, "notscam.xyz"), null);
});

test("scanHtml flags seed-phrase forms and off-site forms, not ordinary pages", () => {
  const bad = scanHtml(`<title>Wallet sync</title><p>Enter your 12-word recovery phrase</p><textarea></textarea><form action="https://collect.evil/x"></form><a href="https://phant0m.app">x</a>`, "https://site.example/");
  assert.equal(verdict(bad.flags), "red");
  assert.deepEqual(bad.forms, ["collect.evil"]);
  assert.ok(bad.links.includes("phant0m.app"));
  const ok = scanHtml(`<title>Docs</title><p>Never share your seed phrase.</p><a href="/about">About</a>`, "https://site.example/");
  assert.equal(verdict(ok.flags), "green");
});

test("scanCode spots drainer kits and heavy obfuscation", () => {
  assert.equal(verdict(scanCode("window.InfernoDrainer = 1", "x")), "red");
  assert.equal(verdict(scanCode(Array(50).fill("_0xab12").join(";"), "x")), "yellow");
  assert.equal(verdict(scanCode("const x = 1; signTransaction(tx)", "x")), "green");
});

test("check() puts it together: new look-alike on a blocklist with a seed-phrase page is red", async () => {
  const realFetch = globalThis.fetch;
  const now = Date.parse("2026-12-04T00:00:00Z");
  globalThis.fetch = async (u) => {
    u = String(u);
    const j = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
    if (u.includes("rdap.org")) return j({ events: [{ eventAction: "registration", eventDate: "2026-11-30T00:00:00Z" }], status: ["active"], entities: [] });
    if (u.includes("archive.org")) return j({ archived_snapshots: {} });
    if (u.includes("dns-query")) return j({ Answer: [{ type: 1, data: "1.2.3.4" }] });
    if (u.includes("phantom/blocklist")) return new Response("- url: phant0m.app\n- url: other.xyz\n");
    if (u.includes("scamsniffer")) return j(["sniffed.xyz"]);
    if (u.startsWith("https://phant0m.app/")) return new Response(`<p>Restore wallet: enter your seed phrase</p><textarea></textarea>`, { headers: { "content-type": "text/html" } });
    return new Response("", { status: 404 });
  };
  try {
    const r = await check("https://phant0m.app/claim", now);
    assert.equal(r.verdict, "red");
    assert.equal(r.registration.ageDays, 4);
    const t = r.flags.map((f) => f.text).join("\n");
    assert.match(t, /Phantom's wallet blocklist/);
    assert.match(t, /imitates phantom\.app/);
    assert.match(t, /Registered 4 days ago/);
    assert.match(t, /seed phrase/);
  } finally { globalThis.fetch = realFetch; }
});

test("parseWhois reads the common WHOIS formats", () => {
  const io = "Domain Name: raydium.io\nUpdated Date: 2026-10-14T01:39:10Z\nCreation Date: 2021-01-27T13:25:48Z\nRegistry Expiry Date: 2028-01-27T13:25:48Z\nRegistrar: Cloudflare, Inc\nDomain Status: clientTransferProhibited https://icann.org\n";
  const r = parseWhois(io);
  assert.equal(r.registered, "2021-01-27T13:25:48.000Z");
  assert.equal(r.expires, "2028-01-27T13:25:48.000Z");
  assert.equal(r.registrar, "Cloudflare, Inc");
  assert.deepEqual(r.status, ["clientTransferProhibited"]);
  assert.equal(parseWhois("created: 2020.05.01\n").registered, "2020-05-01T00:00:00.000Z");
  assert.equal(parseWhois("No match for domain"), null);
});
