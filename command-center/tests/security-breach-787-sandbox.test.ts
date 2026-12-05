import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  handlePaddleWebhook,
  paddleTestOrgsFromEnv,
  planTableFromEnv,
  priceTableFromEnv,
  type EventRecord,
  type EventStatus,
  type PaddleStore,
  type PaddleWebhookEnv,
  type PurchaseRecord,
  type SubscriptionStatus,
} from "../../supabase/functions/_shared/paddle";

/**
 * Breach, PR #787 (Paddle sandbox grants only to PADDLE_TEST_ORG_IDS), the handler half. The database half, where the
 * referral reward is actually paid, is tests/security/test_sec_breach_787_sandbox.py.
 *
 * BR-787-01  A sandbox purchase of an allow-listed test workspace is recorded exactly like a live one, so the database
 *            (0165 referral_payment_paid, 0182 owner analytics, 0063 margin report) cannot tell test-card money from
 *            real money: a real referrer is paid real credits for it. FAILS until the record says sandbox.
 * BR-787-02  With PADDLE_WEBHOOK_ENV unset, a past_due state for a subscription the database has never seen is
 *            recorded at once, and a NEW past_due subscription puts its paid plan on the workspace
 *            (org_plan_internal counts past_due). A sandbox deployment whose env var was forgotten therefore gives any
 *            workspace a paid plan from a public test card whose renewal was made to fail; once the env is later set
 *            to sandbox, the cancellation is refused for that non-listed workspace, so the plan stays for good.
 *            FAILS until a non-granting state is let through only for a subscription that already exists.
 *
 * The rest pin properties that held under attack: nothing in the body chooses the environment, org-id case/format
 * tricks do not pass the list, the API top-up and the plan payment are gated on the resolved workspace, a refund of a
 * refused sandbox purchase moves nothing, and the logs name neither the list nor the secret.
 */

const SECRET = "pdl_ntfset_lab_only_not_a_real_secret";
const TEST_ORG = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CUSTOMER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PRICE_STARTER = "pri_01starter0000000000000000";
const PRICE_CREATOR = "pri_01plancreator000000000000";
const PRODUCT = "pro_01apitopup00000000000000";
const TXN = "txn_01h000000000000000000000aa";
const ADJ = "adj_01h000000000000000000000bb";
const SUB = "sub_01h000000000000000000000cc";
const CTM = "ctm_01h000000000000000000000dd";
const NOW_MS = 1_760_000_000_000;

const prices = priceTableFromEnv((n) => ({ PADDLE_PRICE_STARTER: PRICE_STARTER })[n]);
const plans = planTableFromEnv([["PADDLE_PLAN_CREATOR", PRICE_CREATOR]], prices);

function sign(body: string) {
  const ts = NOW_MS / 1000;
  return `ts=${ts};h1=${createHmac("sha256", SECRET).update(`${ts}:${body}`).digest("hex")}`;
}

class Store implements PaddleStore {
  events = new Map<string, EventRecord>();
  orgs = new Set([TEST_ORG, CUSTOMER]);
  credited: string[] = [];
  api: string[] = [];
  refunds: string[] = [];
  subs = new Map<string, { org: string; plan: string; status: SubscriptionStatus }>();
  grants: string[] = [];
  async eventStatus(id: string) {
    return this.events.get(id)?.status ?? null;
  }
  async recordEvent(r: EventRecord) {
    const cur = this.events.get(r.eventId);
    if (!cur || cur.status === "failed") this.events.set(r.eventId, r);
  }
  async orgExists(id: string) {
    return this.orgs.has(id);
  }
  async addPurchasedCredits(org: string, _c: number, ext: string) {
    this.credited.push(`${org}:${ext}`);
    return { duplicate: false };
  }
  async findPurchase(t: string): Promise<PurchaseRecord | null> {
    const r = [...this.events.values()].find((e) => e.transactionId === t && e.eventType === "transaction.completed");
    return r
      ? { status: r.status as EventStatus, orgId: r.orgId ?? null, credits: r.credits ?? null, currency: r.currency ?? null, amountMinor: r.amountMinor ?? null }
      : null;
  }
  async refundPurchasedCredits(ext: string) {
    this.refunds.push(ext);
    return { duplicate: false, requested: 0, taken: 0, shortfall: 0 };
  }
  async addApiTopup(org: string, _cents: number, ext: string) {
    this.api.push(`${org}:${ext}`);
    return { duplicate: false };
  }
  async findApiTopup() {
    return null;
  }
  async refundApiTopup() {
    return { duplicate: false, requested: 0, taken: 0, shortfall: 0 };
  }
  async findSubscriptionOrg(id: string) {
    return this.subs.get(id)?.org ?? null;
  }
  async upsertSubscription(s: Parameters<NonNullable<PaddleStore["upsertSubscription"]>>[0]) {
    const plan = s.planId ?? this.subs.get(s.subscriptionId)?.plan;
    if (!plan) throw new Error("a new subscription needs a known plan");
    this.subs.set(s.subscriptionId, { org: s.orgId, plan, status: s.status });
    return { stale: false };
  }
  async grantSubscriptionCredits(g: Parameters<NonNullable<PaddleStore["grantSubscriptionCredits"]>>[0]) {
    this.grants.push(`${g.orgId}:${g.planId}`);
    return { duplicate: false, granted: 2000 };
  }
}

function deliver(store: Store, event: object, mode: PaddleWebhookEnv, testOrgs: ReadonlySet<string> = new Set([TEST_ORG]), lines?: string[]) {
  const body = JSON.stringify(event);
  const sink = (...a: unknown[]) => lines?.push(a.map(String).join(" "));
  return handlePaddleWebhook(
    { method: "POST", rawBody: body, signature: sign(body) },
    { secret: SECRET, prices, plans, store, apiProductId: PRODUCT, now: () => NOW_MS, log: { info: sink, warn: sink, error: sink }, mode, testOrgs },
  );
}

const purchase = (org: string, extra: Record<string, unknown> = {}, id = "evt_01buy", top: Record<string, unknown> = {}) => ({
  event_id: id,
  event_type: "transaction.completed",
  occurred_at: "2026-12-01T10:00:00Z",
  ...top,
  data: {
    id: TXN,
    status: "completed",
    currency_code: "USD",
    custom_data: { org_id: org },
    items: [{ price: { id: PRICE_STARTER }, quantity: 1 }],
    details: { totals: { grand_total: "1000" } },
    ...extra,
  },
});

const subState = (status: string, data: Record<string, unknown> = {}, id = `evt_sub_${status}`) => ({
  event_id: id,
  event_type: "subscription.updated",
  occurred_at: "2026-12-01T10:00:00Z",
  data: {
    id: SUB,
    status,
    customer_id: CTM,
    custom_data: { org_id: CUSTOMER },
    items: [{ price: { id: PRICE_CREATOR }, quantity: 1 }],
    current_billing_period: { starts_at: "2026-12-01T10:00:00Z", ends_at: "2027-01-01T10:00:00Z" },
    ...data,
  },
});

describe("BR-787-01: a sandbox grant must be recorded as sandbox", () => {
  it("BR-787-01 the allow-listed sandbox purchase's event differs from the same purchase booked live", async () => {
    const sandbox = new Store();
    const live = new Store();
    expect((await deliver(sandbox, purchase(TEST_ORG), "sandbox")).body).toMatchObject({ status: "processed" });
    expect((await deliver(live, purchase(TEST_ORG), "production")).body).toMatchObject({ status: "processed" });
    const s = sandbox.events.get("evt_01buy");
    const p = live.events.get("evt_01buy");
    // Identical rows mean referral_payment_paid (0165) and the revenue reports count test-card money as real money.
    expect(s, "the sandbox payment_events row is indistinguishable from a production one").not.toEqual(p);
  });
});

describe("BR-787-02: unset env must not record a NEW subscription that keeps a paid plan", () => {
  it("BR-787-02 past_due for a subscription the database has never seen puts no plan on the workspace", async () => {
    const store = new Store();
    const res = await deliver(store, subState("past_due"), "unknown", new Set());
    expect(store.subs.get(SUB), `recorded as ${JSON.stringify(res.body)}: org_plan_internal counts past_due`).toBeUndefined();
  });

  it("a past_due for a subscription that already exists still lands while the env is unset (the PR's intent)", async () => {
    const store = new Store();
    store.subs.set(SUB, { org: CUSTOMER, plan: "creator", status: "active" });
    expect((await deliver(store, subState("past_due"), "unknown", new Set())).body).toMatchObject({ status: "processed" });
    expect(store.subs.get(SUB)?.status).toBe("past_due");
  });
});

describe("properties that held (PR #787)", () => {
  it("nothing in the body chooses the environment", async () => {
    const store = new Store();
    const spoof = purchase(CUSTOMER, { environment: "production", custom_data: { org_id: CUSTOMER, env: "production", test_org_ids: CUSTOMER } }, "evt_spoof", {
      environment: "production",
      mode: "production",
    });
    expect((await deliver(store, spoof, "sandbox")).body).toMatchObject({ status: "rejected" });
    expect(store.credited).toEqual([]);
  });

  it.each([
    ["upper case", CUSTOMER.toUpperCase()],
    ["padded", ` ${TEST_ORG} `],
    ["braced", `{${TEST_ORG}}`],
    ["urn", `urn:uuid:${TEST_ORG}`],
    ["listed id with a suffix", `${TEST_ORG}0`],
    ["two ids", `${TEST_ORG},${CUSTOMER}`],
  ])("org-id format trick (%s) credits nothing but the listed workspace", async (_why, raw) => {
    const store = new Store();
    await deliver(store, purchase(raw), "sandbox");
    for (const c of store.credited) expect(c.startsWith(`${TEST_ORG}:`)).toBe(true);
    expect(store.credited.filter((c) => c.startsWith(`${CUSTOMER}:`))).toEqual([]);
  });

  it("the list parser keeps uuids only: a ';' list, a wildcard or a near-uuid allows nobody", () => {
    expect(paddleTestOrgsFromEnv(`${TEST_ORG};${CUSTOMER}`).size).toBe(0);
    expect(paddleTestOrgsFromEnv("*").size).toBe(0);
    expect(paddleTestOrgsFromEnv(`${TEST_ORG}x`).size).toBe(0);
  });

  it("a signed sandbox event replayed after the deployment switches to production is not granted again", async () => {
    const store = new Store();
    await deliver(store, purchase(CUSTOMER), "sandbox");
    expect((await deliver(store, purchase(CUSTOMER), "production")).body).toMatchObject({ duplicate: true, status: "rejected" });
    expect(store.credited).toEqual([]);
  });

  it("an API top-up in sandbox is gated on the workspace", async () => {
    const store = new Store();
    const topup = purchase(CUSTOMER, {
      custom_data: { org_id: CUSTOMER, purpose: "api_topup" },
      items: [{ quantity: 1, price: { id: "pri_01nc000000000000000000000", product_id: PRODUCT, unit_price: { amount: "2500", currency_code: "USD" } } }],
      details: { totals: { subtotal: "2500", discount: "0", tax: "0", total: "2500", credit: "0", grand_total: "2500" } },
    }, "evt_topup");
    expect((await deliver(store, topup, "sandbox")).body).toMatchObject({ status: "rejected" });
    expect(store.api).toEqual([]);
    expect((await deliver(new Store(), topup, "unknown")).status).toBe(503);
  });

  it("a plan payment with no custom_data is gated on the workspace the subscription resolves to", async () => {
    const store = new Store();
    store.subs.set(SUB, { org: CUSTOMER, plan: "creator", status: "active" });
    const paid = purchase("", {
      custom_data: null,
      subscription_id: SUB,
      customer_id: CTM,
      origin: "subscription_recurring",
      items: [{ price: { id: PRICE_CREATOR }, quantity: 1 }],
      billing_period: { starts_at: "2026-12-01T10:00:00Z", ends_at: "2027-01-01T10:00:00Z" },
      details: { totals: { grand_total: "1900" } },
    }, "evt_renew");
    expect((await deliver(store, paid, "sandbox")).body).toMatchObject({ status: "rejected" });
    expect(store.grants).toEqual([]);
  });

  it("a sandbox state change for a non-listed workspace is refused whatever the state", async () => {
    for (const status of ["active", "trialing", "past_due", "canceled", "paused"]) {
      const store = new Store();
      expect((await deliver(store, subState(status), "sandbox")).body, status).toMatchObject({ status: "rejected" });
      expect(store.subs.size).toBe(0);
    }
  });

  it("a refund of a refused sandbox purchase moves nothing", async () => {
    const store = new Store();
    await deliver(store, purchase(CUSTOMER), "sandbox");
    const adj = {
      event_id: "evt_adj",
      event_type: "adjustment.updated",
      occurred_at: "2026-12-02T10:00:00Z",
      data: { id: ADJ, action: "refund", status: "approved", type: "full", transaction_id: TXN, currency_code: "USD", totals: { total: "1000", currency_code: "USD" } },
    };
    expect((await deliver(store, adj, "sandbox")).body).toMatchObject({ status: "ignored" });
    expect(store.refunds).toEqual([]);
  });

  it("the logs name neither an allow-listed workspace nor any part of the secret", async () => {
    const lines: string[] = [];
    await deliver(new Store(), purchase(CUSTOMER), "sandbox", new Set([TEST_ORG]), lines);
    await deliver(new Store(), purchase(TEST_ORG, {}, "evt_ok"), "sandbox", new Set([TEST_ORG]), lines);
    await deliver(new Store(), purchase(CUSTOMER, {}, "evt_unk"), "unknown", new Set([TEST_ORG]), lines);
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) {
      expect(l).not.toContain(TEST_ORG);
      expect(l).not.toContain(SECRET);
      expect(l).not.toContain(SECRET.slice(0, 12));
    }
  });
});
