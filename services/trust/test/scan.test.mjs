import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDmarc, parseSpf, permutations, splitDomain, findingsFrom, grade } from "../src/exposure/scan.mjs";

test("DMARC and SPF parsing", () => {
  assert.deepEqual(parseDmarc(["v=DMARC1; p=reject; pct=50; rua=mailto:x@y.z"]), { raw: "v=DMARC1; p=reject; pct=50; rua=mailto:x@y.z", policy: "reject", sp: undefined, pct: 50, rua: "mailto:x@y.z" });
  assert.equal(parseDmarc(["unrelated"]), null);
  const spf = parseSpf(["v=spf1 include:_spf.google.com include:zoho.in ~all"]);
  assert.equal(spf.all, "~");
  assert.equal(spf.lookups, 2);
  assert.equal(parseSpf(["v=spf1 a mx", "v=spf1 -all"]).multiple, true);
});

test("lookalike permutations cover TLD swaps and typos, exclude the original", () => {
  assert.deepEqual(splitDomain("acme.co.in"), { label: "acme", tld: "co.in" });
  const p = permutations("acme.co.in");
  assert.ok(p.includes("acme.com"));
  assert.ok(p.includes("acme.in"));
  assert.ok(p.includes("acm.co.in"));
  assert.ok(p.includes("acme-pay.co.in"));
  assert.ok(!p.includes("acme.co.in"));
  assert.ok(p.length <= 140);
});

const clean = {
  email: { mx: ["mx.zoho.in"], provider: "Zoho", spf: { all: "-", lookups: 1 }, dmarc: { policy: "reject", pct: 100 }, dkimSelectors: ["zmail"], mtaSts: true },
  lookalikes: { checked: 100, registered: [], mailCapable: 0 },
  web: { https: true, redirectsToHttps: true, headers: { hsts: true, csp: true, xfo: true }, server: "nginx", poweredBy: null },
  tls: { ok: true, authorized: true, daysLeft: 80 },
  exposure: { hosts: [{ ip: "1.2.3.4", ports: [443], vulns: [], tags: [] }], subdomains: { count: 3, risky: [] } },
};

test("a well-configured domain scores A", () => {
  const f = findingsFrom(clean);
  assert.equal(f.length, 0);
  assert.equal(grade(f).letter, "A");
});

test("missing DMARC, open database port and CVEs drive the grade down", () => {
  const bad = structuredClone(clean);
  bad.email.dmarc = null;
  bad.exposure.hosts[0].ports = [443, 3306];
  bad.exposure.hosts[0].vulns = ["CVE-2024-1", "CVE-2024-2"];
  bad.lookalikes = { checked: 100, registered: [{ domain: "acme-pay.com", mail: true }], mailCapable: 1 };
  const f = findingsFrom(bad);
  const ids = f.map((x) => x.id);
  assert.ok(ids.includes("DMARC_MISSING") && ids.includes("RISKY_PORTS") && ids.includes("KNOWN_CVES") && ids.includes("LOOKALIKE_MAIL"));
  assert.ok(["D", "E", "F"].includes(grade(f).letter));
});

test("CDN-tagged hosts don't raise risky-port findings", () => {
  const cdn = structuredClone(clean);
  cdn.exposure.hosts[0] = { ip: "1.2.3.4", ports: [8080], vulns: [], tags: ["cdn"] };
  assert.equal(findingsFrom(cdn).some((x) => x.id === "RISKY_PORTS"), false);
});
