import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  CREDIT_PACKS as WEBHOOK_PACKS,
  StoreError,
  createRestStore,
  decideAdjustment,
  decideTransaction,
  MAX_BODY_BYTES,
  handlePaddleWebhook,
  parseSignatureHeader,
  readBodyCapped,
  priceTableFromEnv,
  refundCredits,
  verifyPaddleSignature,
  shortfallWords,
  onHoldWords,
  type EventRecord,
  type EventStatus,
  type Logger,
  type PaddleStore,
  type PurchaseRecord,
} from "../../supabase/functions/_shared/paddle";
import { CREDIT_PACKS as APP_PACKS } from "@/lib/paddle";

// The Edge Function's logic (supabase/functions/_shared/paddle.ts) is
// runtime-neutral, so it is tested here with the Command Center's tooling.

const SECRET = "pdl_ntfset_test_secret";
const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const PRICE_STARTER = "pri_01starter0000000000000000";
const PRICE_STUDIO = "pri_01studio00000000000000000";
const TXN = "txn_01h000000000000000000000aa";
const ADJ = "adj_01h000000000000000000000bb";
const NOW_MS = 1_760_000_000_000;
const NOW_S = NOW_MS / 1000;

const prices = priceTableFromEnv(
  (name) => ({ PADDLE_PRICE_STARTER: PRICE_STARTER, PADDLE_PRICE_STUDIO: PRICE_STUDIO })[name],
);

function sign(body: string, ts = NOW_S, secret = SECRET): string {
  const h1 = createHmac("sha256", secret).update(`${ts}:${body}`).digest("hex");
  return `ts=${ts};h1=${h1}`;
}

function completed(overrides: Record<string, unknown> = {}, eventId = "evt_01purchase") {
  return JSON.stringify({
    event_id: eventId,
    event_type: "transaction.completed",
    occurred_at: "2026-09-26T10:00:00Z",
    notification_id: "ntf_01x",
    data: {
      id: TXN,
      status: "completed",
      currency_code: "USD",
      custom_data: { org_id: ORG, user_id: USER },
      items: [{ price: { id: PRICE_STARTER }, quantity: 1 }],
      details: { totals: { grand_total: "1000" } },
      ...overrides,
    },
  });
}

function adjustment(data: Record<string, unknown> = {}, eventId = "evt_01refund", type = "adjustment.updated") {
  return JSON.stringify({
    event_id: eventId,
    event_type: type,
    occurred_at: "2026-09-27T10:00:00Z",
    data: {
      id: ADJ,
      action: "refund",
      status: "approved",
      type: "partial",
      transaction_id: TXN,
      currency_code: "USD",
      totals: { total: "250", currency_code: "USD" },
      ...data,
    },
  });
}

/** An in-memory stand-in for the database, with 0020/0021's idempotency. */
class FakeStore implements PaddleStore {
  events = new Map<string, EventRecord>();
  orgs = new Set([ORG]);
  credited = new Map<string, { org: string; credits: number }>();
  refunds = new Map<string, { amount: number | null; reason: string }>();
  /** What the next refund answers past `requested` (0167: part of a shortfall can be on hold). Null = everything taken. */
  refundResult: { taken: number; shortfall: number; onHold?: number | null } | null = null;
  failNext: StoreError | Error | null = null;

  private maybeFail() {
    if (this.failNext) {
      const e = this.failNext;
      this.failNext = null;
      throw e;
    }
  }
  async eventStatus(id: string) {
    return this.events.get(id)?.status ?? null;
  }
  async recordEvent(r: EventRecord) {
    const cur = this.events.get(r.eventId);
    if (cur && cur.status !== "failed") return;
    this.events.set(r.eventId, r);
  }
  async orgExists(id: string) {
    return this.orgs.has(id);
  }
  async addPurchasedCredits(org: string, credits: number, ext: string) {
    this.maybeFail();
    if (this.credited.has(ext)) return { duplicate: true };
    this.credited.set(ext, { org, credits });
    return { duplicate: false };
  }
  async findPurchase(txn: string): Promise<PurchaseRecord | null> {
    const rows = [...this.events.values()].filter(
      (e) => e.transactionId === txn && e.eventType === "transaction.completed",
    );
    const r = rows.find((e) => e.status === "processed" || e.status === "duplicate") ?? rows[0];
    return r
      ? {
          status: r.status as EventStatus,
          orgId: r.orgId ?? null,
          credits: r.credits ?? null,
          currency: r.currency ?? null,
          amountMinor: r.amountMinor ?? null,
        }
      : null;
  }
  async refundPurchasedCredits(ext: string, id: string, amount: number | null, _note: string, reason: string) {
    this.maybeFail();
    if (this.refunds.has(id)) return { duplicate: true, requested: 0, taken: 0, shortfall: 0 };
    this.refunds.set(id, { amount, reason });
    const requested = amount ?? this.credited.get(ext)?.credits ?? 0;
    if (this.refundResult) return { duplicate: false, requested, ...this.refundResult };
    return { duplicate: false, requested, taken: requested, shortfall: 0 };
  }
}

const quiet = { info() {}, warn() {}, error() {} };

function deliver(store: FakeStore, body: string, signature: string | null = sign(body), method = "POST", log: Logger = quiet) {
  return handlePaddleWebhook(
    { method, rawBody: body, signature },
    { secret: SECRET, prices, store, now: () => NOW_MS, log, mode: "production", testOrgs: new Set() },
  );
}

describe("Paddle signature", () => {
  it("accepts the HMAC of ts:rawBody with the destination secret", async () => {
    const body = completed();
    expect(await verifyPaddleSignature(body, sign(body), SECRET, NOW_S)).toBe("ok");
  });

  it("refuses a body changed by one byte (e.g. a re-serialised JSON)", async () => {
    const body = completed();
    expect(await verifyPaddleSignature(body + " ", sign(body), SECRET, NOW_S)).toBe("mismatch");
  });

  it("refuses a signature made with another secret", async () => {
    const body = completed();
    expect(await verifyPaddleSignature(body, sign(body, NOW_S, "other"), SECRET, NOW_S)).toBe("mismatch");
  });

  it("refuses a replay older than five minutes, and one from the future", async () => {
    const body = completed();
    expect(await verifyPaddleSignature(body, sign(body, NOW_S - 301), SECRET, NOW_S)).toBe("stale");
    expect(await verifyPaddleSignature(body, sign(body, NOW_S + 301), SECRET, NOW_S)).toBe("stale");
    expect(await verifyPaddleSignature(body, sign(body, NOW_S - 299), SECRET, NOW_S)).toBe("ok");
  });

  it("accepts any h1 while a secret is being rotated", async () => {
    const body = completed();
    const good = sign(body).split(";h1=")[1];
    const header = `ts=${NOW_S};h1=${"0".repeat(64)};h1=${good}`;
    expect(await verifyPaddleSignature(body, header, SECRET, NOW_S)).toBe("ok");
  });

  it("says missing / malformed rather than guessing", async () => {
    expect(await verifyPaddleSignature("{}", null, SECRET, NOW_S)).toBe("missing");
    expect(await verifyPaddleSignature("{}", "h1=abc", SECRET, NOW_S)).toBe("malformed");
    expect(parseSignatureHeader(`ts=1;h1=${"a".repeat(63)}`)).toBeNull();
    expect(parseSignatureHeader(`ts=12;h1=${"A".repeat(64)}`)).toEqual({ ts: 12, h1: ["a".repeat(64)] });
  });
});

describe("credit packs", () => {
  it("the Command Center sells exactly the packs the webhook credits", () => {
    expect(APP_PACKS.map((p) => [p.id, p.credits])).toEqual(WEBHOOK_PACKS.map((p) => [p.id, p.credits]));
  });

  it("a pack whose price id is unset or malformed is simply not for sale", () => {
    const t = priceTableFromEnv((n) => ({ PADDLE_PRICE_STARTER: "not-a-price", PADDLE_PRICE_CREATOR: " " })[n]);
    expect(t.size).toBe(0);
  });
});

describe("transaction.completed", () => {
  const data = (o: Record<string, unknown> = {}) => JSON.parse(completed(o)).data;

  it("credits the pack's amount, not anything the client sent", () => {
    const d = decideTransaction(data({ custom_data: { org_id: ORG, user_id: USER, credits: 999999 } }), prices);
    expect(d).toMatchObject({ kind: "purchase", orgId: ORG, credits: 1000, transactionId: TXN, amountMinor: 1000 });
  });

  it("multiplies by quantity and adds lines", () => {
    const d = decideTransaction(
      data({
        items: [
          { price: { id: PRICE_STARTER }, quantity: 2 },
          { price: { id: PRICE_STUDIO }, quantity: 1 },
        ],
      }),
      prices,
    );
    expect(d).toMatchObject({ kind: "purchase", credits: 22000 });
  });

  it("rejects a price that is not one of our packs — the whole transaction", () => {
    const d = decideTransaction(
      data({ items: [{ price: { id: PRICE_STARTER }, quantity: 1 }, { price: { id: "pri_01someoneelse000000000000" }, quantity: 1 }] }),
      prices,
    );
    expect(d.kind).toBe("reject");
  });

  it("rejects a paid transaction with no organization instead of crediting nobody silently", () => {
    expect(decideTransaction(data({ custom_data: {} }), prices).kind).toBe("reject");
    expect(decideTransaction(data({ custom_data: { org_id: "'; drop table x" } }), prices).kind).toBe("reject");
  });

  it("ignores a transaction that is not completed", () => {
    expect(decideTransaction(data({ status: "paid" }), prices).kind).toBe("ignore");
  });
});

describe("adjustments", () => {
  const data = (o: Record<string, unknown> = {}) => JSON.parse(adjustment(o)).data;

  it("only an approved refund or chargeback takes credits back", () => {
    expect(decideAdjustment(data()).kind).toBe("refund");
    expect(decideAdjustment(data({ action: "chargeback" }))).toMatchObject({ kind: "refund", reason: "chargeback" });
    expect(decideAdjustment(data({ status: "pending_approval" })).kind).toBe("ignore");
    expect(decideAdjustment(data({ status: "rejected" })).kind).toBe("ignore");
    expect(decideAdjustment(data({ action: "chargeback_warning" })).kind).toBe("ignore");
    expect(decideAdjustment(data({ action: "credit" })).kind).toBe("ignore");
  });

  it("a partial refund takes back credits in proportion to the money returned", () => {
    const purchase = { credits: 1000, currency: "USD", amountMinor: 1000 };
    expect(refundCredits({ full: false, currency: "USD", amountMinor: 250 }, purchase)).toEqual({ amount: 250, unsized: false });
    expect(refundCredits({ full: false, currency: "USD", amountMinor: 333 }, { ...purchase, amountMinor: 999 })).toEqual({
      amount: 333.33,
      unsized: false,
    });
  });

  it("a full refund, or one at least the price, takes back everything not yet refunded", () => {
    const purchase = { credits: 1000, currency: "USD", amountMinor: 1000 };
    expect(refundCredits({ full: true, currency: null, amountMinor: null }, purchase).amount).toBeNull();
    expect(refundCredits({ full: false, currency: "USD", amountMinor: 1000 }, purchase)).toEqual({ amount: null, unsized: false });
  });

  it("does not guess a partial refund in another currency or without totals", () => {
    const purchase = { credits: 1000, currency: "USD", amountMinor: 1000 };
    expect(refundCredits({ full: false, currency: "EUR", amountMinor: 250 }, purchase).unsized).toBe(true);
    expect(refundCredits({ full: false, currency: "USD", amountMinor: null }, purchase).unsized).toBe(true);
  });
});

describe("handlePaddleWebhook", () => {
  it("refuses an unsigned or forged delivery and touches nothing", async () => {
    const store = new FakeStore();
    const body = completed();
    expect((await deliver(store, body, null)).status).toBe(401);
    expect((await deliver(store, body, sign(body, NOW_S, "guess"))).status).toBe(401);
    expect(store.credited.size).toBe(0);
    expect(store.events.size).toBe(0);
  });

  it("refuses everything when the secret is not configured", async () => {
    const body = completed();
    const res = await handlePaddleWebhook(
      { method: "POST", rawBody: body, signature: sign(body) },
      { secret: "", prices, store: new FakeStore(), now: () => NOW_MS, log: quiet, mode: "production", testOrgs: new Set() },
    );
    expect(res.status).toBe(500);
  });

  it("credits a purchase once, however many times it is delivered", async () => {
    const store = new FakeStore();
    const first = await deliver(store, completed());
    expect(first).toEqual({ status: 200, body: { ok: true, status: "processed" } });
    const again = await deliver(store, completed());
    expect(again.body).toMatchObject({ duplicate: true });
    // The same transaction under a new event id is still credited once (0020's external_id).
    const other = await deliver(store, completed({}, "evt_01other"));
    expect(other.body).toMatchObject({ status: "duplicate" });
    expect([...store.credited.values()]).toEqual([{ org: ORG, credits: 1000 }]);
    expect(store.events.get("evt_01purchase")).toMatchObject({ status: "processed", credits: 1000, amountMinor: 1000, currency: "USD" });
  });

  it("records a purchase for an unknown organization as rejected, answers 200, credits nothing", async () => {
    const store = new FakeStore();
    store.orgs.clear();
    const res = await deliver(store, completed());
    expect(res.status).toBe(200);
    expect(store.events.get("evt_01purchase")?.status).toBe("rejected");
    expect(store.credited.size).toBe(0);
  });

  it("answers 500 on a transient database failure, so Paddle retries, and the retry credits", async () => {
    const store = new FakeStore();
    store.failNext = new StoreError("add_purchased_credits: HTTP 503", null);
    expect((await deliver(store, completed())).status).toBe(500);
    expect(store.events.get("evt_01purchase")?.status).toBe("failed");
    expect((await deliver(store, completed())).status).toBe(200);
    expect(store.events.get("evt_01purchase")?.status).toBe("processed");
    expect(store.credited.size).toBe(1);
  });

  it("a permanent database refusal is recorded as rejected, not retried forever", async () => {
    const store = new FakeStore();
    store.failNext = new StoreError("add_purchased_credits: HTTP 409 23505", "23505");
    const res = await deliver(store, completed());
    expect(res.status).toBe(200);
    expect(store.events.get("evt_01purchase")?.status).toBe("rejected");
  });

  it("refunds in proportion, once", async () => {
    const store = new FakeStore();
    await deliver(store, completed());
    expect((await deliver(store, adjustment())).status).toBe(200);
    expect(store.refunds.get(ADJ)).toEqual({ amount: 250, reason: "refund" });
    // adjustment.updated re-sent, and a later update of the same adjustment:
    await deliver(store, adjustment());
    await deliver(store, adjustment({}, "evt_01refund2"));
    expect(store.refunds.size).toBe(1);
  });

  it("a shortfall that sat on a hold is reported as on hold, not as spent (0167, rule 5)", async () => {
    const store = new FakeStore();
    await deliver(store, completed());
    store.refundResult = { taken: 50, shortfall: 200, onHold: 150 };
    const warns: string[] = [];
    await deliver(store, adjustment(), sign(adjustment()), "POST", { info() {}, warn: (m: string) => warns.push(m), error() {} });
    expect(store.events.get("evt_01refund")?.detail).toBe(
      "refund: took back 50 of 250 credits; shortfall 200 (150 on hold, taken back if the hold is released and not spent)",
    );
    expect(warns).toEqual([
      `paddle-webhook: refund ${ADJ}: 150 credits are on hold, taken back if the hold is released and not spent; 50 credits were already spent and could not be taken back`,
    ]);
  });

  it("words a shortfall by what the database reports, and never calls an unknown split spent", () => {
    expect(shortfallWords({ shortfall: 300, onHold: 0 })).toBe("300 credits were already spent and could not be taken back");
    expect(shortfallWords({ shortfall: 300, onHold: 300 })).toBe("300 credits are on hold, taken back if the hold is released and not spent");
    expect(shortfallWords({ shortfall: 300, onHold: null })).toBe("300 credits could not be taken back now");
    expect(shortfallWords({ shortfall: 300 })).toBe("300 credits could not be taken back now");
    // An on-hold figure above the shortfall is never reported as more than the shortfall.
    expect(onHoldWords({ shortfall: 100, onHold: 400 })).toBe(" (100 on hold, taken back if the hold is released and not spent)");
    expect(onHoldWords({ shortfall: 100, onHold: null })).toBe("");
  });

  it("a refund that arrives before its purchase asks Paddle to retry", async () => {
    const store = new FakeStore();
    const res = await deliver(store, adjustment());
    expect(res.status).toBe(503);
    expect(store.refunds.size).toBe(0);
    await deliver(store, completed());
    expect((await deliver(store, adjustment())).status).toBe(200);
    expect(store.refunds.size).toBe(1);
  });

  it("a refund of a purchase that was never credited moves nothing", async () => {
    const store = new FakeStore();
    store.orgs.clear();
    await deliver(store, completed());
    const res = await deliver(store, adjustment());
    expect(res.status).toBe(200);
    expect(store.events.get("evt_01refund")?.status).toBe("ignored");
    expect(store.refunds.size).toBe(0);
  });

  it("ignores events it does not handle with 200", async () => {
    const store = new FakeStore();
    // subscription.* is handled since 0034 (tests/paddle-subscriptions.test.ts).
    const body = JSON.stringify({ event_id: "evt_01cust", event_type: "customer.updated", data: {} });
    const res = await deliver(store, body);
    expect(res.status).toBe(200);
    expect(store.events.get("evt_01cust")?.status).toBe("ignored");
  });

  it("rejects a non-POST and a non-event body", async () => {
    const store = new FakeStore();
    expect((await deliver(store, completed(), sign(completed()), "GET")).status).toBe(405);
    expect((await deliver(store, "not json")).status).toBe(400);
  });
});

// The body is read with a cap BEFORE the signature is checked (ledger BR-S-019): an unauthenticated caller must not
// be able to make the function buffer an arbitrarily large body.
describe("readBodyCapped", () => {
  const enc = new TextEncoder();
  const stream = (chunks: Uint8Array[], onPull?: () => void) => {
    let i = 0;
    return new ReadableStream<Uint8Array>({
      pull(c) {
        onPull?.();
        if (i < chunks.length) c.enqueue(chunks[i++]);
        else c.close();
      },
    });
  };
  const reqOf = (body: ReadableStream<Uint8Array> | null, headers: Record<string, string> = {}) => ({
    headers: new Headers(headers),
    body,
  });

  it("reads an ordinary delivery whole, as the exact text the signature covers (multi-byte characters intact)", async () => {
    const body = completed({ notes: "naïve ✓ Ёлка" });
    const bytes = enc.encode(body);
    const read = await readBodyCapped(reqOf(stream([bytes.slice(0, 7), bytes.slice(7)])));
    expect(read).toEqual({ ok: true, text: body });
    // ...and it still verifies and credits through the handler
    const store = new FakeStore();
    const res = await handlePaddleWebhook(
      { method: "POST", rawBody: (read as { text: string }).text, signature: sign(body) },
      { secret: SECRET, prices, store, now: () => NOW_MS, log: quiet, mode: "production", testOrgs: new Set() },
    );
    expect(res.status).toBe(200);
  });

  it("preserves the raw body byte for byte: trailing whitespace, multi-byte text and chunk splits mid-character, and the HMAC still verifies", async () => {
    const body = completed({ notes: "Ёлка ✓ 日本語 😀" }) + "\n \t\r\n";
    const bytes = enc.encode(body);
    // split inside a multi-byte character on purpose
    const cut = bytes.findIndex((b) => b >= 0xf0) + 2;
    const read = await readBodyCapped(reqOf(stream([bytes.slice(0, cut), bytes.slice(cut, cut + 5), bytes.slice(cut + 5)])));
    expect(read.ok).toBe(true);
    const text = (read as { text: string }).text;
    expect(text).toBe(body);
    expect(Buffer.from(enc.encode(text)).equals(Buffer.from(bytes))).toBe(true);
    const header = sign(body);
    expect(await verifyPaddleSignature(text, header, SECRET, NOW_S)).toBe("ok");
    // and it is exactly what the handler credits from
    const store = new FakeStore();
    const res = await handlePaddleWebhook(
      { method: "POST", rawBody: text, signature: header },
      { secret: SECRET, prices, store, now: () => NOW_MS, log: quiet, mode: "production", testOrgs: new Set() },
    );
    expect(res.status).toBe(200);
    // one trailing byte changed anywhere breaks it
    expect(await verifyPaddleSignature(text.trimEnd(), header, SECRET, NOW_S)).toBe("mismatch");
  });

  it("refuses a declared Content-Length over the cap without reading a byte", async () => {
    const body = stream([enc.encode("{}")]);
    const read = await readBodyCapped(reqOf(body, { "content-length": String(MAX_BODY_BYTES + 1) }));
    expect(read).toEqual({ ok: false, reason: "too_large" });
    // no reader was ever taken: the stream was left alone
    expect(body.locked).toBe(false);
  });

  it("cuts a body with no length (or a false one) off at the cap and cancels the upload", async () => {
    let pulled = 0;
    let cancelled = false;
    const chunk = new Uint8Array(64 * 1024).fill(32);
    const endless = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled += 1;
        c.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    expect(await readBodyCapped(reqOf(endless))).toEqual({ ok: false, reason: "too_large" });
    expect(cancelled).toBe(true);
    // 1 MB is 16 chunks; the stream's own read-ahead adds a few, never the whole upload.
    expect(pulled).toBeLessThan(40);
    const lying = await readBodyCapped(reqOf(stream([new Uint8Array(3000).fill(32)]), { "content-length": "10" }), 1000);
    expect(lying).toEqual({ ok: false, reason: "too_large" });
  });

  it("a body exactly at the cap passes; no body is the empty text (the signature check then refuses it)", async () => {
    expect(await readBodyCapped(reqOf(stream([new Uint8Array(1000).fill(65)])), 1000)).toMatchObject({ ok: true });
    expect(await readBodyCapped(reqOf(null))).toEqual({ ok: true, text: "" });
    const res = await handlePaddleWebhook(
      { method: "POST", rawBody: "", signature: null },
      { secret: SECRET, prices, store: new FakeStore(), now: () => NOW_MS, log: quiet, mode: "production", testOrgs: new Set() },
    );
    expect(res.status).toBe(401);
  });

  it("the handler's own limit is unchanged (1 MB of text is still 413 there)", async () => {
    const big = "x".repeat(MAX_BODY_BYTES + 1);
    const res = await handlePaddleWebhook(
      { method: "POST", rawBody: big, signature: sign(big) },
      { secret: SECRET, prices, store: new FakeStore(), now: () => NOW_MS, log: quiet, mode: "production", testOrgs: new Set() },
    );
    expect(res.status).toBe(413);
  });
});

describe("createRestStore", () => {
  it("calls the service-role RPCs and never puts the key in an error", async () => {
    const calls: { url: string; body: unknown; headers: Record<string, string> }[] = [];
    const key = "service-key-never-logged";
    const store = createRestStore({
      url: "https://proj.supabase.co/",
      serviceKey: key,
      fetch: async (url, init) => {
        calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null, headers: init?.headers as Record<string, string> });
        if (url.endsWith("/rpc/add_purchased_credits")) return new Response(JSON.stringify({ duplicate: false }), { status: 200 });
        return new Response(JSON.stringify({ code: "42501", message: "denied", hint: key }), { status: 403 });
      },
    });
    expect(await store.addPurchasedCredits(ORG, 1000, TXN, "note")).toEqual({ duplicate: false });
    expect(calls[0].url).toBe("https://proj.supabase.co/rest/v1/rpc/add_purchased_credits");
    expect(calls[0].body).toEqual({ p_org: ORG, p_amount: 1000, p_external_id: TXN, p_note: "note" });
    expect(calls[0].headers.apikey).toBe(key);

    const err = await store.orgExists(ORG).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StoreError);
    expect((err as StoreError).code).toBe("42501");
    expect((err as StoreError).message).not.toContain(key);
  });
});

describe("createRestStore: the environment is recorded with the event (migration 0291)", () => {
  const event: EventRecord = { eventId: "evt_1", eventType: "transaction.completed", occurredAt: null, status: "processed", detail: "x" };
  function storeAnswering(missingEnvFunction: boolean) {
    const calls: { fn: string; body: Record<string, unknown> }[] = [];
    const store = createRestStore({
      url: "https://proj.supabase.co",
      serviceKey: "k",
      fetch: async (url, init) => {
        const fn = url.split("/rpc/")[1] ?? url;
        calls.push({ fn, body: JSON.parse(String(init?.body ?? "null")) });
        if (missingEnvFunction && fn === "record_payment_event_env") {
          return new Response(JSON.stringify({ code: "PGRST202", message: "not found" }), { status: 404 });
        }
        return new Response(JSON.stringify("processed"), { status: 200 });
      },
    });
    return { store, calls };
  }

  it("sandbox and production are written through record_payment_event_env with p_environment", async () => {
    for (const environment of ["sandbox", "production"] as const) {
      const { store, calls } = storeAnswering(false);
      await store.recordEvent({ ...event, environment });
      expect(calls.map((c) => c.fn)).toEqual(["record_payment_event_env"]);
      expect(calls[0].body).toMatchObject({ p_environment: environment, p_provider: "paddle", p_event_id: "evt_1" });
    }
  });

  it("the environment unset records through record_payment_event, as before 0291", async () => {
    const { store, calls } = storeAnswering(false);
    await store.recordEvent({ ...event, environment: null });
    expect(calls.map((c) => c.fn)).toEqual(["record_payment_event"]);
    expect(calls[0].body).not.toHaveProperty("p_environment");
  });

  it("before 0291 is applied a production event still lands (fallback); a sandbox one fails rather than pass as money", async () => {
    const live = storeAnswering(true);
    await live.store.recordEvent({ ...event, environment: "production" });
    expect(live.calls.map((c) => c.fn)).toEqual(["record_payment_event_env", "record_payment_event"]);

    const sandbox = storeAnswering(true);
    const err = await sandbox.store.recordEvent({ ...event, environment: "sandbox" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StoreError);
    expect(sandbox.calls.map((c) => c.fn)).toEqual(["record_payment_event_env"]);
  });

  it("the handler hands the store the deployment's environment on every event it records", async () => {
    const seen: (string | null | undefined)[] = [];
    for (const mode of ["sandbox", "production", "unknown"] as const) {
      const store = new FakeStore();
      const orig = store.recordEvent.bind(store);
      store.recordEvent = async (r: EventRecord) => {
        seen.push(r.environment);
        return orig(r);
      };
      const body = JSON.stringify({ event_id: `evt_env_${mode}`, event_type: "customer.created", occurred_at: "2026-12-01T10:00:00Z", data: {} });
      await handlePaddleWebhook(
        { method: "POST", rawBody: body, signature: sign(body) },
        { secret: SECRET, prices: priceTableFromEnv(() => undefined), store, now: () => NOW_MS, log: { info() {}, warn() {}, error() {} }, mode, testOrgs: new Set() },
      );
    }
    expect(seen).toEqual(["sandbox", "production", null]);
  });
});

// A deployment whose Paddle is the SANDBOX holds the sandbox destination's secret, so a sandbox delivery (paid with a
// public test card) verifies exactly like a live one: nothing in the event says which Paddle sent it. Only the
// function's own environment can say so, and then it may credit the allow-listed test workspaces only.
describe("sandbox mode (PADDLE_WEBHOOK_ENV)", () => {
  const TEST_ORG = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  type Mode = "sandbox" | "production" | "unknown";
  function deliverIn(store: FakeStore, body: string, mode: Mode, testOrgs: ReadonlySet<string> = new Set()) {
    return handlePaddleWebhook(
      { method: "POST", rawBody: body, signature: sign(body) },
      { secret: SECRET, prices, store, now: () => NOW_MS, log: quiet, mode, testOrgs },
    );
  }

  it("a sandbox (test-card) purchase for a workspace that is not allow-listed grants nothing, answers 200 and says why", async () => {
    const store = new FakeStore();
    const res = await deliverIn(store, completed(), "sandbox");
    expect(res).toEqual({ status: 200, body: { ok: true, status: "rejected" } });
    expect(store.credited.size).toBe(0);
    expect(store.events.get("evt_01purchase")).toMatchObject({ status: "rejected", orgId: ORG, transactionId: TXN });
    expect(store.events.get("evt_01purchase")?.detail).toMatch(/PADDLE_TEST_ORG_IDS/);
  });

  it("a sandbox purchase for an allow-listed test workspace is credited", async () => {
    const store = new FakeStore();
    store.orgs.add(TEST_ORG);
    const body = completed({ custom_data: { org_id: TEST_ORG.toUpperCase(), user_id: USER } });
    const res = await deliverIn(store, body, "sandbox", new Set([TEST_ORG]));
    expect(res.body).toMatchObject({ status: "processed" });
    expect([...store.credited.values()]).toEqual([{ org: TEST_ORG, credits: 1000 }]);
  });

  it("production credits every workspace, as before", async () => {
    const store = new FakeStore();
    expect((await deliverIn(store, completed(), "production")).body).toMatchObject({ status: "processed" });
    expect([...store.credited.values()]).toEqual([{ org: ORG, credits: 1000 }]);
  });

  it("an unset or unknown environment grants nothing but answers 503, so Paddle redelivers once the owner sets it", async () => {
    const store = new FakeStore();
    const res = await deliverIn(store, completed(), "unknown");
    expect(res.status).toBe(503);
    expect(store.credited.size).toBe(0);
    expect(store.events.get("evt_01purchase")).toMatchObject({ status: "failed" });
    expect(store.events.get("evt_01purchase")?.detail).toMatch(/PADDLE_WEBHOOK_ENV/);
    // The owner sets PADDLE_WEBHOOK_ENV=production and redeploys: Paddle's retry of the same event credits, once.
    expect((await deliverIn(store, completed(), "production")).body).toMatchObject({ status: "processed" });
    expect([...store.credited.values()]).toEqual([{ org: ORG, credits: 1000 }]);
  });

  it("a terminal sandbox rejection stays rejected after a mode/list correction and repeated signed replay", async () => {
    const store = new FakeStore();
    const grant = vi.spyOn(store, "addPurchasedCredits");
    const body = completed();
    expect((await deliverIn(store, body, "sandbox")).body).toMatchObject({ status: "rejected" });
    const original = { ...store.events.get("evt_01purchase")! };
    for (const mode of ["sandbox", "production", "production"] as const) {
      const result = await deliverIn(store, body, mode, new Set([ORG]));
      expect(result).toEqual({ status: 200, body: { ok: true, duplicate: true, status: "rejected" } });
    }
    expect(grant).not.toHaveBeenCalled();
    expect(store.credited.size).toBe(0);
    expect(store.events.get("evt_01purchase")).toEqual(original);
  });

  it("unknown-mode recovery calls the pack grant only once across repeated production deliveries", async () => {
    const store = new FakeStore();
    const grant = vi.spyOn(store, "addPurchasedCredits");
    const body = completed();
    expect((await deliverIn(store, body, "unknown")).status).toBe(503);
    expect(grant).not.toHaveBeenCalled();
    expect((await deliverIn(store, body, "production")).body).toMatchObject({ status: "processed" });
    expect((await deliverIn(store, body, "production")).body).toMatchObject({ duplicate: true, status: "processed" });
    expect(grant).toHaveBeenCalledTimes(1);
    expect([...store.credited.values()]).toEqual([{ org: ORG, credits: 1000 }]);
  });

  it("an invalid signature cannot recover an unknown-mode failed event or mutate its audit state", async () => {
    const store = new FakeStore();
    const body = completed();
    await deliverIn(store, body, "unknown");
    const original = { ...store.events.get("evt_01purchase")! };
    const grant = vi.spyOn(store, "addPurchasedCredits");
    const result = await handlePaddleWebhook(
      { method: "POST", rawBody: body, signature: sign(body + "tampered") },
      { secret: SECRET, prices, store, now: () => NOW_MS, log: quiet, mode: "production", testOrgs: new Set() },
    );
    expect(result.status).toBe(401);
    expect(grant).not.toHaveBeenCalled();
    expect(store.events.get("evt_01purchase")).toEqual(original);
  });

  it("taking credits back is never gated: a refund lands in sandbox mode for a credited test workspace", async () => {
    const store = new FakeStore();
    store.orgs.add(TEST_ORG);
    const allow = new Set([TEST_ORG]);
    await deliverIn(store, completed({ custom_data: { org_id: TEST_ORG } }), "sandbox", allow);
    // Even with the list emptied afterwards, the refund still takes back what was granted.
    const res = await deliverIn(store, adjustment(), "sandbox");
    expect(res.body).toMatchObject({ status: "processed" });
    expect(store.refunds.size).toBe(1);
  });

  it("reads the environment and the list as the edge function does: production only when it says so", async () => {
    const { paddleWebhookEnvFromEnv, paddleTestOrgsFromEnv } = await import("../../supabase/functions/_shared/paddle");
    expect(paddleWebhookEnvFromEnv("production")).toBe("production");
    expect(paddleWebhookEnvFromEnv(" Production ")).toBe("production");
    expect(paddleWebhookEnvFromEnv("sandbox")).toBe("sandbox");
    for (const raw of [undefined, null, "", "live", "prod", "test"]) expect(paddleWebhookEnvFromEnv(raw)).toBe("unknown");
    expect([...paddleTestOrgsFromEnv(`${TEST_ORG.toUpperCase()}, not-a-uuid\n${ORG}`)]).toEqual([TEST_ORG, ORG]);
    expect(paddleTestOrgsFromEnv(undefined).size).toBe(0);
  });
});
