import { test } from "node:test";
import assert from "node:assert/strict";
import { zeptoSend } from "../src/lib/zeptomail.mjs";

test("not configured → no request", async () => {
  assert.deepEqual(await zeptoSend(null, { to: "a@b.in", subject: "x", text: "y" }), { sent: false, reason: "not_configured" });
});

test("builds the ZeptoMail request and adds the token prefix", async (t) => {
  let seen;
  t.mock.method(globalThis, "fetch", async (url, opts) => { seen = { url, opts }; return new Response("{}", { status: 201 }); });
  const r = await zeptoSend({ token: "abc", from: "hello@anviinnovate.com", replyTo: "hello@anviinnovate.com" }, { to: ["x@y.in"], subject: "Hi", text: "t", html: "<p>h</p>" });
  assert.equal(r.sent, true);
  assert.equal(seen.url, "https://api.zeptomail.in/v1.1/email");
  assert.equal(seen.opts.headers.authorization, "Zoho-enczapikey abc");
  const body = JSON.parse(seen.opts.body);
  assert.equal(body.from.address, "hello@anviinnovate.com");
  assert.equal(body.to[0].email_address.address, "x@y.in");
  assert.equal(body.reply_to[0].address, "hello@anviinnovate.com");
});

test("API error is reported, not thrown", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ error: { code: "TM_4001" } }), { status: 401 }));
  const r = await zeptoSend({ token: "bad" }, { to: "x@y.in", subject: "s", text: "t", from: "hello@anviinnovate.com" });
  assert.equal(r.sent, false);
  assert.equal(r.reason, "zepto_401");
});
