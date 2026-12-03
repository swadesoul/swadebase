// Signed test-payload tests for the refund/dispute handlers (2026-12-03). Test secrets only; no Stripe or DB calls leave this process.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { captureServe, FakeDb, installFetch, stripeSign, SUPABASE_URL, takeHandler } from "./fakes.ts";

const SECRETS = {
  ABAGALE_FOUNDING_PASS_WEBHOOK_SECRET: "whsec_test_fp_" + crypto.randomUUID(),
  VSW_STRIPE_WEBHOOK_SECRET: "whsec_test_vsw_" + crypto.randomUUID(),
  BLACKTALES_STRIPE_WEBHOOK_SECRET: "whsec_test_bt_" + crypto.randomUUID(),
  ABAGALE_STRIPE_WEBHOOK_SECRET: "whsec_test_router_" + crypto.randomUUID(),
};
for (const [k, v] of Object.entries(SECRETS)) Deno.env.set(k, v);
Deno.env.set("SUPABASE_URL", SUPABASE_URL);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-role-test");
Deno.env.set("STRIPE_SECRET_KEY", "sk_test_fake");
Deno.env.delete("STRIPE_REVERSALS_ACCEPT_TEST");

const db = new FakeDb(); const charges: Record<string, any> = {}; const mails: any[] = []; const forwards: any[] = [];
installFetch(db, charges, mails, forwards);
captureServe();
const FN = new URL("../functions/", import.meta.url).href;
await import(FN + "abg-founding-pass-fulfill/index.ts"); const foundingPass = takeHandler();
await import(FN + "vsw-stripe-webhook/index.ts"); const vsw = takeHandler();
await import(FN + "blacktales-stripe-webhook/index.ts"); const blacktales = takeHandler();
await import(FN + "abg-stripe-router/index.ts"); const router = takeHandler();
const { routeEvent } = await import(FN + "abg-_shared/stripe-router-core.ts");

let n = 0;
const ev = (type: string, object: any, livemode = true) => ({ id: `evt_test_${++n}`, object: "event", type, livemode, created: Math.floor(Date.now() / 1000), api_version: "2025-08-27.basil", data: { object } });
async function post(h: any, secret: string, event: any, opts: { badSig?: boolean; t?: number } = {}) {
  const raw = JSON.stringify(event);
  const sig = opts.badSig ? await stripeSign(raw, "whsec_wrong") : await stripeSign(raw, secret, opts.t);
  const res = await h(new Request("http://fn.local/", { method: "POST", body: raw, headers: { "stripe-signature": sig, "content-type": "application/json" } }));
  return { status: res.status, body: await res.json().catch(() => null) };
}
const fullRefund = (ch: string, pi: string, cus: string | null) => ({ id: ch, object: "charge", amount: 2000, amount_refunded: 2000, refunded: true, payment_intent: pi, customer: cus });
const dispute = (id: string, ch: string, pi: string | null, status = "needs_response") => ({ id, object: "dispute", charge: ch, payment_intent: pi, status });
const ledger = (key: string): any => db.rows("paid_fulfillments").find((r) => r.fulfillment_key === key) ?? {};

// ---------------- Founding Pass ----------------
const FP = SECRETS.ABAGALE_FOUNDING_PASS_WEBHOOK_SECRET;
function seedPasses() {
  db.seed("paid_fulfillments", []);
  db.seed("founding_passes", [
    { id: "p1", pass_number: 1, status: "active", user_id: "u1", email: "a@example.test", stripe_payment_intent_id: "pi_fp1" },
    { id: "p2", pass_number: 2, status: "active", user_id: "u2", email: "b@example.test", stripe_payment_intent_id: "pi_fp2" },
  ]);
  db.seed("user_entitlements", [
    { id: "e1", product_id: "founding_pass_2027", stripe_payment_intent_id: "pi_fp1", access_status: "active" },
    { id: "e2", product_id: "founding_pass_2027", stripe_payment_intent_id: "pi_fp2", access_status: "active" },
  ]);
}
Deno.test("founding pass: bad and stale signatures are rejected before any write", async () => {
  seedPasses(); const before = db.log.length;
  assertEquals((await post(foundingPass, FP, ev("charge.refunded", fullRefund("ch_1", "pi_fp1", "cus_1")), { badSig: true })).status, 400);
  assertEquals((await post(foundingPass, FP, ev("charge.refunded", fullRefund("ch_1", "pi_fp1", "cus_1")), { t: Math.floor(Date.now() / 1000) - 3600 })).status, 400);
  assertEquals(db.log.length, before);
});
Deno.test("founding pass: test-mode refund at the live endpoint changes nothing", async () => {
  seedPasses();
  const r = await post(foundingPass, FP, ev("charge.refunded", fullRefund("ch_1", "pi_fp1", "cus_1"), false));
  assertEquals(r.body.reason, "test_mode_event");
  assertEquals(db.rows("founding_passes")[0].status, "active");
  assertEquals(db.rows("paid_fulfillments").length, 0);
});
Deno.test("founding pass: full refund revokes once; resend is a duplicate", async () => {
  seedPasses();
  const e = ev("charge.refunded", fullRefund("ch_1", "pi_fp1", "cus_1"));
  const r = await post(foundingPass, FP, e);
  assertEquals(r.status, 200); assertEquals(r.body.status, "refunded");
  assertEquals(db.rows("founding_passes")[0].status, "refunded");
  assertEquals(db.rows("user_entitlements")[0].access_status, "revoked");
  assertEquals(db.rows("founding_passes")[1].status, "active");
  assertEquals(ledger("refund:ch_1").status, "done");
  const again = await post(foundingPass, FP, e);
  assertEquals(again.body.duplicate, true);
  assertEquals(db.rows("paid_fulfillments").length, 1);
});
Deno.test("founding pass: partial refund changes nothing", async () => {
  seedPasses();
  const partial = { ...fullRefund("ch_p", "pi_fp1", "cus_1"), amount_refunded: 500, refunded: false };
  const r = await post(foundingPass, FP, ev("charge.refunded", partial));
  assertEquals(r.status, 200); assertEquals(db.rows("founding_passes")[0].status, "active"); assertEquals(db.rows("paid_fulfillments").length, 0);
});
Deno.test("founding pass: dispute opened -> suspended/paused, won -> active, lost -> revoked; refunded stays refunded", async () => {
  seedPasses();
  await post(foundingPass, FP, ev("charge.dispute.created", dispute("dp_1", "ch_a", "pi_fp1")));
  assertEquals(db.rows("founding_passes")[0].status, "suspended"); assertEquals(db.rows("user_entitlements")[0].access_status, "paused");
  await post(foundingPass, FP, ev("charge.dispute.closed", dispute("dp_1", "ch_a", "pi_fp1", "won")));
  assertEquals(db.rows("founding_passes")[0].status, "active"); assertEquals(db.rows("user_entitlements")[0].access_status, "active");
  await post(foundingPass, FP, ev("charge.dispute.created", dispute("dp_2", "ch_b", "pi_fp2")));
  await post(foundingPass, FP, ev("charge.dispute.closed", dispute("dp_2", "ch_b", "pi_fp2", "lost")));
  assertEquals(db.rows("founding_passes")[1].status, "revoked");
  // refund then a won dispute must not re-activate
  seedPasses();
  await post(foundingPass, FP, ev("charge.refunded", fullRefund("ch_r", "pi_fp1", "cus_1")));
  await post(foundingPass, FP, ev("charge.dispute.closed", dispute("dp_3", "ch_r", "pi_fp1", "won")));
  assertEquals(db.rows("founding_passes")[0].status, "refunded");
});
Deno.test("founding pass: refund for an unknown payment intent is ignored", async () => {
  seedPasses();
  const r = await post(foundingPass, FP, ev("charge.refunded", fullRefund("ch_x", "pi_other", "cus_9")));
  assertEquals(r.body.reason, "not_a_founding_pass"); assertEquals(db.rows("paid_fulfillments").length, 0);
});

// ---------------- Router ----------------
Deno.test("router: founding-pass refunds/disputes route to founding-pass-fulfill; others fall through", async () => {
  const fake = {
    from: (t: string) => { const q: any = { _t: t, _f: [] as any[], select() { return q; }, eq(c: string, v: string) { q._f.push([c, v]); return q; }, limit() {
      const rows = (t === "founding_passes" ? [{ id: "p1", stripe_payment_intent_id: "pi_fp1" }] : []).filter((r: any) => q._f.every(([c, v]: any) => r[c] === v));
      return Promise.resolve({ data: rows, error: null }); }, maybeSingle() { return Promise.resolve({ data: null, error: null }); } }; return q; },
  };
  const stripe = { charges: { retrieve: async (id: string) => ({ id, payment_intent: id === "ch_d" ? "pi_fp1" : "pi_zz" }) }, checkout: { sessions: { list: async () => ({ has_more: false, data: [] }) } } };
  assertEquals(await routeEvent(fake, ev("charge.refunded", fullRefund("ch_1", "pi_fp1", "cus")), stripe), "founding-pass-fulfill");
  assertEquals(await routeEvent(fake, ev("charge.dispute.created", dispute("dp", "ch_d", null)), stripe), "founding-pass-fulfill");
  assertEquals(await routeEvent(fake, ev("charge.refunded", fullRefund("ch_2", "pi_zz", "cus")), stripe), null);
});
Deno.test("router: invalid signature is rejected", async () => {
  const r = await post(router, SECRETS.ABAGALE_STRIPE_WEBHOOK_SECRET, ev("charge.refunded", fullRefund("ch_1", "pi_fp1", "cus")), { badSig: true });
  assertEquals(r.status, 400); assertEquals(forwards.length, 0);
});

// ---------------- VideoSayWhat ----------------
const VS = SECRETS.VSW_STRIPE_WEBHOOK_SECRET;
function seedVsw() {
  db.seed("paid_fulfillments", []);
  db.seed("profiles", [
    { id: "v1", user_id: "vu1", email: "c@example.test", tier: "creator", minutes_limit: 300, stripe_customer_id: "cus_v1", subscription_period_end: "2027-01-01T00:00:00Z" },
    { id: "v2", user_id: "vu2", email: "d@example.test", tier: "pro", minutes_limit: 1200, stripe_customer_id: "cus_v2", subscription_period_end: "2027-01-01T00:00:00Z" },
  ]);
}
Deno.test("vsw: bad signature rejected; test-mode refund ignored", async () => {
  seedVsw();
  assertEquals((await post(vsw, VS, ev("charge.refunded", fullRefund("ch_v", "pi_v", "cus_v1")), { badSig: true })).status, 400);
  const r = await post(vsw, VS, ev("charge.refunded", fullRefund("ch_v", "pi_v", "cus_v1"), false));
  assertEquals(r.body.reason, "test_mode_event"); assertEquals(db.rows("profiles")[0].tier, "creator");
});
Deno.test("vsw: full refund drops to free once and keeps the prior plan in the ledger", async () => {
  seedVsw();
  const e = ev("charge.refunded", fullRefund("ch_v", "pi_v", "cus_v1"));
  const r = await post(vsw, VS, e);
  assertEquals(r.status, 200);
  assertEquals(db.rows("profiles")[0].tier, "free"); assertEquals(db.rows("profiles")[0].minutes_limit, 1);
  assertEquals(ledger("refund:ch_v").detail.previous.tier, "creator");
  assertEquals((await post(vsw, VS, e)).body.duplicate, true);
  assertEquals(db.rows("profiles")[1].tier, "pro");
});
Deno.test("vsw: dispute opened then won restores the plan exactly once (customer read from the charge)", async () => {
  seedVsw(); charges["ch_d2"] = { id: "ch_d2", customer: "cus_v2", payment_intent: "pi_d2" };
  await post(vsw, VS, ev("charge.dispute.created", dispute("dp_v", "ch_d2", "pi_d2")));
  assertEquals(db.rows("profiles")[1].tier, "free");
  const won = ev("charge.dispute.closed", dispute("dp_v", "ch_d2", "pi_d2", "won"));
  const r = await post(vsw, VS, won);
  assertEquals(r.body.restored, true); assertEquals(db.rows("profiles")[1].tier, "pro"); assertEquals(db.rows("profiles")[1].minutes_limit, 1200);
  assertEquals((await post(vsw, VS, won)).body.duplicate, true);
  // no double credit: minutes are restored to the plan value, never added
  assertEquals(db.rows("profiles")[1].minutes_limit, 1200);
});
Deno.test("vsw: a won dispute after a full refund does not restore", async () => {
  seedVsw(); charges["ch_r2"] = { id: "ch_r2", customer: "cus_v1", payment_intent: "pi_r2" };
  await post(vsw, VS, ev("charge.dispute.created", dispute("dp_r", "ch_r2", "pi_r2")));
  await post(vsw, VS, ev("charge.refunded", fullRefund("ch_r2", "pi_r2", "cus_v1")));
  const r = await post(vsw, VS, ev("charge.dispute.closed", dispute("dp_r", "ch_r2", "pi_r2", "won")));
  assertEquals(r.body.restored, false); assertEquals(db.rows("profiles")[0].tier, "free");
});
Deno.test("vsw: refund for a customer that is not a VSW profile is ignored", async () => {
  seedVsw();
  const r = await post(vsw, VS, ev("charge.refunded", fullRefund("ch_o", "pi_o", "cus_other")));
  assertEquals(r.body.reason, "not_a_vsw_customer"); assertEquals(db.rows("paid_fulfillments").length, 0);
});

// ---------------- Black Tales ----------------
const BT = SECRETS.BLACKTALES_STRIPE_WEBHOOK_SECRET;
function seedBt(multi = false) {
  db.seed("paid_fulfillments", []);
  db.seed("films", [{ id: "f1", expires_at: "2027-06-01T00:00:00Z" }, { id: "f2", expires_at: "2027-06-01T00:00:00Z" }]);
  const rows = [{ id: "c1", user_id: "bu1", email: "e@example.test", status: "active", film_id: "f1", period_end: "2027-06-01T00:00:00Z", stripe_customer_id: "cus_b1" }];
  if (multi) rows.push({ id: "c2", user_id: "bu1", email: "e@example.test", status: "active", film_id: "f2", period_end: "2027-06-01T00:00:00Z", stripe_customer_id: "cus_b1" });
  db.seed("listing_credits", rows);
}
Deno.test("black tales: refund hides the film once; dispute won restores; test mode ignored", async () => {
  seedBt();
  assertEquals((await post(blacktales, BT, ev("charge.refunded", fullRefund("ch_b", "pi_b", "cus_b1"), false))).body.reason, "test_mode_event");
  assertEquals(db.rows("listing_credits")[0].status, "active");
  await post(blacktales, BT, ev("charge.dispute.created", dispute("dp_b", "ch_b", "pi_b")));
  // dispute has no customer; read from charge
  charges["ch_b"] = { id: "ch_b", customer: "cus_b1" };
  await post(blacktales, BT, ev("charge.dispute.created", dispute("dp_b2", "ch_b", "pi_b")));
  assertEquals(db.rows("listing_credits")[0].status, "suspended");
  await post(blacktales, BT, ev("charge.dispute.closed", dispute("dp_b2", "ch_b", "pi_b", "won")));
  assertEquals(db.rows("listing_credits")[0].status, "active"); assertEquals(db.rows("films")[0].expires_at, "2027-06-01T00:00:00Z");
  const e = ev("charge.refunded", fullRefund("ch_b", "pi_b", "cus_b1"));
  await post(blacktales, BT, e);
  assertEquals(db.rows("listing_credits")[0].status, "refunded"); assert(db.rows("films")[0].expires_at < "2027");
  assertEquals((await post(blacktales, BT, e)).body.duplicate, true);
});
Deno.test("black tales: several listing credits on one customer are held for review, nothing changes", async () => {
  seedBt(true);
  const r = await post(blacktales, BT, ev("charge.refunded", fullRefund("ch_m", "pi_m", "cus_b1")));
  assertEquals(r.body.needs_review, true);
  assert(db.rows("listing_credits").every((c) => c.status === "active"));
  assertEquals(ledger("refund:ch_m").status, "needs_review");
});
Deno.test("no email is sent by any reversal", () => { assertEquals(mails.length, 0); });
