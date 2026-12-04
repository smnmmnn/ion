import { createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, createCipheriv, sign, type JsonWebKey } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { log } from "./log.js";

export interface PushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

interface PushFile {
  vapid: { publicKey: string; privateJwk: JsonWebKey };
  subscriptions: (PushSubscription & { addedAt: string })[];
}

export interface PushMessage {
  title: string;
  body: string;
  tag: string;
  urgent?: boolean;
}

const PUSH_SERVICES = [/^web\.push\.apple\.com$/, /\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const MAX_SUBSCRIPTIONS = 5;
const MAX_PER_MINUTE = 6;
const RECORD_SIZE = 4096;
const RETRY_DELAYS_MS = [1000, 4000];
const RETRY_AFTER_CAP_MS = 30_000;

const b64url = (b: Buffer) => b.toString("base64url");
const fromB64url = (s: string) => Buffer.from(s, "base64url");

export function allowedEndpoint(endpoint: string, extraHosts: string[] = []): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (extraHosts.includes(url.host)) return url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  return url.protocol === "https:" && !url.port && PUSH_SERVICES.some((re) => re.test(url.hostname));
}

export function validSubscription(s: unknown, extraHosts: string[] = []): s is PushSubscription {
  const sub = s as PushSubscription | undefined;
  if (!sub || typeof sub.endpoint !== "string" || typeof sub.keys?.p256dh !== "string" || typeof sub.keys?.auth !== "string") return false;
  if (fromB64url(sub.keys.p256dh).length !== 65 || fromB64url(sub.keys.auth).length !== 16) return false;
  return allowedEndpoint(sub.endpoint, extraHosts);
}

export function encryptPayload(plaintext: Buffer, sub: PushSubscription, salt = randomBytes(16)): Buffer {
  const uaPublic = fromB64url(sub.keys.p256dh);
  const authSecret = fromB64url(sub.keys.auth);
  const local = createECDH("prime256v1");
  const asPublic = local.generateKeys();
  const shared = local.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

export function vapidHeader(endpoint: string, vapid: PushFile["vapid"], contact: string, now = Date.now()): string {
  const enc = (o: unknown) => b64url(Buffer.from(JSON.stringify(o)));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: contact };
  const unsigned = `${enc({ typ: "JWT", alg: "ES256" })}.${enc(claims)}`;
  const key = createPrivateKey({ key: vapid.privateJwk, format: "jwk" });
  const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${b64url(signature)}, k=${vapid.publicKey}`;
}

function newVapid(): PushFile["vapid"] {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const raw = Buffer.concat([Buffer.from([4]), fromB64url(jwk.x!), fromB64url(jwk.y!)]);
  return { publicKey: b64url(raw), privateJwk: privateKey.export({ format: "jwk" }) };
}

function failureReason(status: number, body: string): string {
  let reason = "";
  try {
    reason = String((JSON.parse(body) as { reason?: unknown }).reason ?? "");
  } catch {
    reason = body;
  }
  reason = reason.replace(/[^\w .,:-]/g, "").trim().slice(0, 60);
  return reason ? `HTTP ${status} ${reason}` : `HTTP ${status}`;
}

function errorReason(err: unknown): string {
  const e = err as { name?: string; cause?: { code?: unknown } };
  const code = typeof e?.cause?.code === "string" ? e.cause.code.replace(/[^\w]/g, "").slice(0, 30) : "";
  return [e?.name ?? "unknown", code].filter(Boolean).join(" ");
}

function retryAfterMs(res: Response): number | undefined {
  const header = res.headers.get("retry-after");
  if (!header) return undefined;
  const value = Number(header);
  return Number.isFinite(value) && value >= 0 ? Math.min(value * 1000, RETRY_AFTER_CAP_MS) : undefined;
}

export class PhonePush {
  private sentAt: number[] = [];
  private failure?: string;

  constructor(
    private file: string,
    private options: { contact: string; extraHosts?: string[]; fetch?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void> } = {
      contact: "mailto:ion@example.com",
    },
  ) {}

  lastFailure(): string | undefined {
    return this.failure;
  }

  private load(): PushFile {
    if (existsSync(this.file)) return JSON.parse(readFileSync(this.file, "utf8")) as PushFile;
    const fresh: PushFile = { vapid: newVapid(), subscriptions: [] };
    this.save(fresh);
    return fresh;
  }

  private save(data: PushFile) {
    writeFileSync(this.file, JSON.stringify(data, null, 2), { mode: 0o600 });
    chmodSync(this.file, 0o600);
  }

  publicKey(): string {
    return this.load().vapid.publicKey;
  }

  subscriberCount(): number {
    return this.load().subscriptions.length;
  }

  subscribe(sub: unknown): boolean {
    if (!validSubscription(sub, this.options.extraHosts)) return false;
    const data = this.load();
    const { endpoint, keys } = sub;
    data.subscriptions = [...data.subscriptions.filter((s) => s.endpoint !== endpoint), { endpoint, keys, addedAt: new Date().toISOString() }].slice(-MAX_SUBSCRIPTIONS);
    this.save(data);
    log("phone.push.subscribed", { service: new URL(endpoint).hostname, count: data.subscriptions.length });
    return true;
  }

  unsubscribeAll() {
    const data = this.load();
    data.subscriptions = [];
    this.save(data);
    log("phone.push.unsubscribed");
  }

  private withinRate(): boolean {
    const now = (this.options.now ?? Date.now)();
    this.sentAt = this.sentAt.filter((t) => now - t < 60_000);
    if (this.sentAt.length >= MAX_PER_MINUTE) return false;
    this.sentAt.push(now);
    return true;
  }

  async send(message: PushMessage): Promise<number> {
    const data = this.load();
    if (!data.subscriptions.length) return 0;
    if (!this.withinRate()) {
      log("phone.push.rate_limited", { tag: message.tag });
      return 0;
    }
    const payload = Buffer.from(JSON.stringify(message));
    let delivered = 0;
    const gone: string[] = [];
    this.failure = undefined;
    for (const sub of data.subscriptions) {
      if (!allowedEndpoint(sub.endpoint, this.options.extraHosts)) {
        gone.push(sub.endpoint);
        continue;
      }
      const outcome = await this.deliver(sub, data.vapid, message, payload);
      if (outcome === "delivered") delivered++;
      if (outcome === "gone") gone.push(sub.endpoint);
    }
    if (gone.length) {
      const fresh = this.load();
      fresh.subscriptions = fresh.subscriptions.filter((s) => !gone.includes(s.endpoint));
      this.save(fresh);
      log("phone.push.dropped_devices", { count: gone.length, left: fresh.subscriptions.length });
    }
    return delivered;
  }

  private async deliver(sub: PushSubscription, vapid: PushFile["vapid"], message: PushMessage, payload: Buffer): Promise<"delivered" | "gone" | "failed"> {
    const doFetch = this.options.fetch ?? fetch;
    const sleep = this.options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const service = new URL(sub.endpoint).hostname;
    for (let attempt = 0; ; attempt++) {
      let wait: number | undefined;
      try {
        const res = await doFetch(sub.endpoint, {
          method: "POST",
          headers: {
            Authorization: vapidHeader(sub.endpoint, vapid, this.options.contact),
            "Content-Encoding": "aes128gcm",
            "Content-Type": "application/octet-stream",
            TTL: message.urgent ? "3600" : "21600",
            Urgency: message.urgent ? "high" : "normal",
            Topic: message.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || "ion",
          },
          body: new Uint8Array(encryptPayload(payload, sub)),
          signal: AbortSignal.timeout(10_000),
          redirect: "error",
        });
        if (res.ok) {
          this.failure = undefined;
          log("phone.push.sent", { tag: message.tag, service, status: res.status, ...(attempt ? { attempt: attempt + 1 } : {}) });
          return "delivered";
        }
        const reason = failureReason(res.status, await res.text().catch(() => ""));
        this.failure = reason;
        const transient = res.status === 429 || res.status >= 500;
        log("phone.push.refused", { tag: message.tag, service, status: res.status, reason, attempt: attempt + 1, willRetry: transient && attempt < RETRY_DELAYS_MS.length });
        if (res.status === 404 || res.status === 410) return "gone";
        if (!transient) return "failed";
        wait = retryAfterMs(res);
      } catch (err) {
        const reason = errorReason(err);
        this.failure = reason;
        log("phone.push.error", { tag: message.tag, service, error: reason, attempt: attempt + 1, willRetry: attempt < RETRY_DELAYS_MS.length });
      }
      if (attempt >= RETRY_DELAYS_MS.length) return "failed";
      await sleep(wait ?? RETRY_DELAYS_MS[attempt]);
    }
  }
}
