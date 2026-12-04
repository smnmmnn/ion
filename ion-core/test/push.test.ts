import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { allowedEndpoint, encryptPayload, PhonePush, validSubscription } = await import("../src/push.js");

function phone() {
  const ecdh = createECDH("prime256v1");
  const pub = ecdh.generateKeys();
  const auth = randomBytes(16);
  return { ecdh, auth, sub: { endpoint: "https://web.push.apple.com/abc", keys: { p256dh: pub.toString("base64url"), auth: auth.toString("base64url") } } };
}

function decrypt(body: Buffer, p: ReturnType<typeof phone>): string {
  const salt = body.subarray(0, 16);
  const idLen = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idLen);
  const ct = body.subarray(21 + idLen);
  const shared = p.ecdh.computeSecret(asPublic);
  const uaPublic = p.ecdh.getPublicKey();
  const ikm = Buffer.from(hkdfSync("sha256", shared, p.auth, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, "last-record delimiter");
  return plain.subarray(0, -1).toString("utf8");
}

test("a payload encrypted for a subscription decrypts with the phone's keys (RFC 8291)", () => {
  const p = phone();
  const body = encryptPayload(Buffer.from('{"title":"Ion"}'), p.sub);
  assert.equal(body.readUInt32BE(16), 4096);
  assert.equal(decrypt(body, p), '{"title":"Ion"}');
});

test("only known push services are accepted as endpoints", () => {
  assert.ok(allowedEndpoint("https://web.push.apple.com/QAbc"));
  assert.ok(allowedEndpoint("https://fcm.googleapis.com/fcm/send/x"));
  assert.ok(!allowedEndpoint("http://web.push.apple.com/x"));
  assert.ok(!allowedEndpoint("https://evil.example/web.push.apple.com"));
  assert.ok(!allowedEndpoint("https://web.push.apple.com.evil.example/x"));
  assert.ok(!allowedEndpoint("https://web.push.apple.com:8443/x"));
  assert.ok(!allowedEndpoint("http://127.0.0.1:9/x"));
  assert.ok(allowedEndpoint("http://127.0.0.1:9/x", ["127.0.0.1:9"]));
  assert.ok(!allowedEndpoint("http://10.0.0.5:9/x", ["10.0.0.5:9"]));
  assert.ok(!validSubscription({ endpoint: "https://web.push.apple.com/x", keys: { p256dh: "short", auth: "short" } }));
  assert.ok(validSubscription(phone().sub));
});

test("send posts an encrypted, VAPID-signed message and keeps the key file private", async () => {
  const file = join(process.env.ION_HOME!, "push-a.json");
  const p = phone();
  const calls: { url: string; init: RequestInit }[] = [];
  const push = new PhonePush(file, { contact: "mailto:ion@example.com", fetch: (async (url: string, init: RequestInit) => (calls.push({ url, init }), new Response(null, { status: 201 }))) as typeof fetch });
  assert.ok(push.subscribe(p.sub));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(await push.send({ title: "Ion", body: "The login fix is done.", tag: "task-t1" }), 1);
  const { url, init } = calls[0];
  assert.equal(url, p.sub.endpoint);
  const headers = init.headers as Record<string, string>;
  assert.equal(headers["Content-Encoding"], "aes128gcm");
  assert.equal(JSON.parse(decrypt(Buffer.from(init.body as Uint8Array), p)).body, "The login fix is done.");
  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(headers.Authorization)!;
  const [h, c, sig] = jwt.split(".");
  assert.equal(JSON.parse(Buffer.from(c, "base64url").toString()).aud, "https://web.push.apple.com");
  const raw = Buffer.from(k, "base64url");
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") }, format: "jwk" });
  assert.ok(verify("sha256", Buffer.from(`${h}.${c}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url")));
  assert.ok(!readFileSync(join(process.env.ION_HOME!, "core.log.jsonl"), "utf8").includes("login fix"), "push text isn't logged");
});

test("subscriptions the push service says are gone are dropped, and bursts are capped", async () => {
  const file = join(process.env.ION_HOME!, "push-b.json");
  let status = 410;
  let t = 0;
  const push = new PhonePush(file, { contact: "mailto:ion@example.com", now: () => t, fetch: (async () => new Response(null, { status })) as typeof fetch });
  push.subscribe(phone().sub);
  assert.equal(await push.send({ title: "Ion", body: "x", tag: "a" }), 0);
  assert.equal(push.subscriberCount(), 0);
  status = 201;
  push.subscribe(phone().sub);
  const sent = [];
  for (let i = 0; i < 8; i++) sent.push(await push.send({ title: "Ion", body: "x", tag: `n${i}` }));
  assert.deepEqual(sent, [1, 1, 1, 1, 1, 0, 0, 0]);
  t = 61_000;
  assert.equal(await push.send({ title: "Ion", body: "x", tag: "later" }), 1);
});

test("a busy or unreachable push service is tried again; a refusal is reported with Apple's reason and not retried", async () => {
  const file = join(process.env.ION_HOME!, "push-c.json");
  const answers: (number | Error)[] = [503, new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }), 201];
  const waits: number[] = [];
  const push = new PhonePush(file, {
    contact: "mailto:ion@example.com",
    sleep: async (ms) => void waits.push(ms),
    fetch: (async () => {
      const next = answers.shift()!;
      if (next instanceof Error) throw next;
      return new Response(next === 403 ? JSON.stringify({ reason: "BadJwtToken" }) : null, { status: next });
    }) as typeof fetch,
  });
  push.subscribe(phone().sub);
  assert.equal(await push.send({ title: "Ion", body: "x", tag: "retry" }), 1);
  assert.deepEqual(waits, [1000, 4000]);
  assert.equal(push.lastFailure(), undefined);

  answers.push(403);
  assert.equal(await push.send({ title: "Ion", body: "x", tag: "refused" }), 0);
  assert.equal(push.lastFailure(), "HTTP 403 BadJwtToken");
  assert.equal(waits.length, 2, "a 403 isn't retried");
  assert.equal(push.subscriberCount(), 1, "a refused device is kept");

  answers.push(new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }), 500, 500);
  assert.equal(await push.send({ title: "Ion", body: "x", tag: "down" }), 0);
  assert.equal(push.lastFailure(), "HTTP 500");
  const log = readFileSync(join(process.env.ION_HOME!, "core.log.jsonl"), "utf8");
  assert.match(log, /"event":"phone.push.error".*"error":"TypeError ENOTFOUND"/);
  assert.match(log, /"event":"phone.push.refused".*"reason":"HTTP 403 BadJwtToken"/);
});
