// Paddle -> credits. A Supabase Edge Function (Deno), deployed with
//   supabase functions deploy paddle-webhook --no-verify-jwt
// because Paddle signs its deliveries with its own secret, not a Supabase JWT.
// See docs/PADDLE_SETUP.md.
//
// This is the only place in the platform that turns a payment into credits,
// and it runs here rather than in the Command Center because it needs the
// service role (add_purchased_credits is service-role only) and the Command
// Center must never hold that key. All the logic lives in ../_shared/paddle.ts,
// which the Command Center's test suite covers; this file only wires the
// environment to it.
//
// Environment (supabase secrets set …):
//   PADDLE_WEBHOOK_SECRET        the notification destination's secret key
//   PADDLE_PRICE_STARTER / _CREATOR / _STUDIO
//                                the Paddle price id of each credit pack
//   PADDLE_API_TOPUP_PRODUCT_ID  the "API balance top-up" product (pro_…);
//                                unset = API top-ups are recorded rejected
//   PADDLE_PLAN_<ID>             the monthly Paddle price id of each plan in
//                                the plans table (0034), e.g. PADDLE_PLAN_PRO;
//                                see docs/BILLING_PLANS.md
//   PADDLE_PROMO_DISCOUNT_IDS    optional: dsc_… ids (comma-separated) that
//                                may give credits at full value; any other
//                                discount scales the credits to what was paid
//   PADDLE_WEBHOOK_ENV           `production` or `sandbox`: which Paddle the
//                                secret above belongs to. Sandbox grants only to
//                                PADDLE_TEST_ORG_IDS; unset or anything else
//                                grants nothing (503, so Paddle redelivers once
//                                it is set). Refunds always land.
//   PADDLE_TEST_ORG_IDS          sandbox only: the test workspaces (uuids,
//                                comma-separated) a test card may credit
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
//                                provided by Supabase to every Edge Function

import {
  createRestStore,
  handlePaddleWebhook,
  paddleTestOrgsFromEnv,
  paddleWebhookEnvFromEnv,
  readBodyCapped,
  planTableFromEnv,
  priceTableFromEnv,
  promoAllowlistFromEnv,
} from "../_shared/paddle.ts";

const env = (name: string) => Deno.env.get(name) ?? undefined;

const supabaseUrl = env("SUPABASE_URL") ?? "";
const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const secret = env("PADDLE_WEBHOOK_SECRET") ?? "";
const prices = priceTableFromEnv(env);
const apiProductId = env("PADDLE_API_TOPUP_PRODUCT_ID") ?? null;
const plans = planTableFromEnv(Object.entries(Deno.env.toObject()), prices);
const promos = promoAllowlistFromEnv(env("PADDLE_PROMO_DISCOUNT_IDS"));
const mode = paddleWebhookEnvFromEnv(env("PADDLE_WEBHOOK_ENV"));
const testOrgs = paddleTestOrgsFromEnv(env("PADDLE_TEST_ORG_IDS"));

if (prices.size === 0) {
  // Said once at boot, by name only: every purchase would be rejected.
  console.error("paddle-webhook: no PADDLE_PRICE_* is set to a valid price id — purchases cannot be credited");
}

// Said once at boot, by name and count only. The accepted words are spelled out because Dodo's word for production
// ("live") is a natural slip here and would otherwise read only as "not set".
if (mode === "unknown") {
  console.error(
    "paddle-webhook: PADDLE_WEBHOOK_ENV must be exactly `production` or `sandbox` (not `live`, not empty) — nothing is granted until it is; refunds still land",
  );
}
// The normal state of a sandbox deployment: a warning, not an error.
if (mode === "sandbox") console.warn(`paddle-webhook: SANDBOX — only the ${testOrgs.size} organization(s) in PADDLE_TEST_ORG_IDS are credited`);
// A typo in a test workspace's uuid would otherwise surface only as that workspace's purchase being refused for good
// (sandbox answers `rejected`, which Paddle does not redeliver), so the skip is said at boot, as a count. An entry that
// fails to parse counts once per uuid inside it, so "A;B" (a semicolon is not a separator) is two lost workspaces, not one.
const listedTokens = [...new Set((env("PADDLE_TEST_ORG_IDS") ?? "").split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))].reduce((n, x) => n + (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x) ? 1 : Math.max(1, (x.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? []).length)), 0);
if (mode === "sandbox" && listedTokens > testOrgs.size) {
  console.error(`paddle-webhook: ${listedTokens - testOrgs.size} entr(y/ies) in PADDLE_TEST_ORG_IDS are not organization uuids and were skipped`);
}

const store = createRestStore({ url: supabaseUrl, serviceKey });

Deno.serve(async (req: Request): Promise<Response> => {
  if (!supabaseUrl || !serviceKey) {
    console.error("paddle-webhook: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing");
    return Response.json({ error: "webhook not configured" }, { status: 500 });
  }
  // The raw text, exactly as sent: the signature is over these bytes. Read with a hard cap and BEFORE the
  // signature check, so an oversized body is refused without being buffered (a non-POST has no body to read).
  let rawBody = "";
  if (req.method === "POST") {
    const read = await readBodyCapped(req);
    if (!read.ok) return Response.json({ error: "payload too large" }, { status: 413 });
    rawBody = read.text;
  }
  const res = await handlePaddleWebhook(
    { method: req.method, rawBody, signature: req.headers.get("paddle-signature") },
    { secret, prices, store, apiProductId, plans, promos, mode, testOrgs },
  );
  return Response.json(res.body, { status: res.status });
});
