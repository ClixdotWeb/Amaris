import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Cashfree payments. The official SDK (cashfree-pg) is replaced by an in-memory Cashfree: orders, payments,
 * sessions, expiry, outages and duplicate order ids behave as the docs describe. No keys, nothing leaves the computer.
 */

type CfOrder = {
  order_id: string; cf_order_id: string; order_amount: number; order_currency: string; order_status: string;
  payment_session_id: string; order_tags?: Record<string, string>; order_expiry_time?: string;
  customer_details?: Record<string, string>; order_meta?: Record<string, string>;
};
type CfPayment = { cf_payment_id: number; order_id: string; payment_status: string; payment_amount: number; payment_currency: string };
const cf = vi.hoisted(() => ({
  orders: new Map<string, CfOrder>(),
  payments: new Map<string, CfPayment[]>(),
  down: false,
  created: [] as CfOrder[],
  analytics: [] as unknown[],
  env: [] as unknown[],
}));
vi.mock("cashfree-pg", () => {
  const fail = (status: number, data: object) => Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, response: { status, data } });
  class Cashfree {
    XApiVersion = "2025-01-01";
    constructor(env: unknown, _id: string, _secret: string, _p?: string, _s?: string, _m?: string, analytics?: boolean) {
      cf.env.push(env);
      cf.analytics.push(analytics);
    }
    async PGCreateOrder(req: CfOrder) {
      if (cf.down) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
      if (cf.orders.has(req.order_id)) throw fail(409, { code: "order_already_exists", message: "order with same id is already present", type: "invalid_request_error" });
      const o = { ...req, cf_order_id: String(1000 + cf.orders.size), order_status: "ACTIVE", order_currency: req.order_currency ?? "INR", payment_session_id: `session_${req.order_id}_${Math.random().toString(36).slice(2)}` };
      cf.orders.set(req.order_id, o);
      cf.created.push(o);
      return { data: { ...o } };
    }
    async PGFetchOrder(id: string) {
      if (cf.down) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
      const o = cf.orders.get(id);
      if (!o) throw fail(404, { code: "order_not_found", message: "order not found" });
      return { data: { ...o } };
    }
    async PGOrderFetchPayments(id: string) {
      if (cf.down) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
      return { data: [...(cf.payments.get(id) ?? [])] };
    }
    async PGTerminateOrder(id: string) {
      const o = cf.orders.get(id)!;
      if (o.order_status === "ACTIVE") o.order_status = "TERMINATED";
      return { data: { ...o } };
    }
  }
  return { Cashfree, CFEnvironment: { SANDBOX: "SANDBOX", PRODUCTION: "PRODUCTION" } };
});

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined), set: (n: string, v: string) => void jar.set(n, v), delete: (n: string) => void jar.delete(n) }),
}));

import { db } from "@/lib/db";
import { mutateStore, readStore } from "@/lib/db/store";
import { settleNotifications } from "@/lib/notifications";
import { orderKey } from "@/lib/customer/tokens";
import { cashfreeConfig, toPaise, toRupees, verifyCashfreeWebhook } from "@/lib/cashfree";
import { isTestPayment } from "@/lib/paymentRef";
import { confirmFromCashfree, reconcilePendingPayments } from "@/lib/payments";
import { checkOnlinePayment, placeCodOrder, startOnlinePayment } from "@/app/(shop)/checkout/pay/actions";
import { POST as webhookPost } from "@/app/api/webhooks/cashfree/route";
import type { NewShopOrder } from "@/lib/db";
import type { ProductWithRelations } from "@/types";

const SECRET = "cf_test_secret_value";
let product: ProductWithRelations;

/** Cashfree's side of things in a test: a customer pays, fails, gives up; the session expires. */
const pay = (cfId: string, over: Partial<CfPayment & { order_amount: number; order_currency: string }> = {}) => {
  const o = cf.orders.get(cfId)!;
  o.order_status = "PAID";
  if (over.order_amount !== undefined) o.order_amount = over.order_amount;
  if (over.order_currency) o.order_currency = over.order_currency;
  const p: CfPayment = { cf_payment_id: 5_000_000_000 + cf.payments.size, order_id: cfId, payment_status: "SUCCESS", payment_amount: over.payment_amount ?? o.order_amount, payment_currency: over.payment_currency ?? o.order_currency };
  cf.payments.set(cfId, [...(cf.payments.get(cfId) ?? []), p]);
  return p;
};
const attempt = (cfId: string, status: "FAILED" | "USER_DROPPED") => {
  const o = cf.orders.get(cfId)!;
  cf.payments.set(cfId, [...(cf.payments.get(cfId) ?? []), { cf_payment_id: 6_000_000_000 + cf.payments.size, order_id: cfId, payment_status: status, payment_amount: o.order_amount, payment_currency: o.order_currency }]);
};

function webhook(type: string, cfId: string, opts: { secret?: string; tamper?: (b: string) => string; ts?: string } = {}) {
  const o = cf.orders.get(cfId);
  const body = JSON.stringify({
    type,
    event_time: new Date().toISOString(),
    data: {
      order: { order_id: cfId, order_amount: o?.order_amount ?? 1, order_currency: "INR", order_tags: o?.order_tags ?? null },
      payment: { cf_payment_id: 7_000_000_001, payment_status: type === "PAYMENT_SUCCESS_WEBHOOK" ? "SUCCESS" : type === "PAYMENT_FAILED_WEBHOOK" ? "FAILED" : "USER_DROPPED", payment_amount: o?.order_amount ?? 1, payment_currency: "INR" },
      customer_details: { customer_name: "Anu Mathew", customer_email: "anu@example.com", customer_phone: "9846012345" },
    },
  });
  const ts = opts.ts ?? String(Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", opts.secret ?? SECRET).update(ts + body).digest("base64");
  const sent = opts.tamper ? opts.tamper(body) : body;
  return webhookPost(new Request("https://shop.example/api/webhooks/cashfree", { method: "POST", headers: { "x-webhook-signature": sig, "x-webhook-timestamp": ts, "x-webhook-version": "2025-01-01", "content-type": "application/json" }, body: sent }));
}

async function newOrder(email = "anu@example.com", extra: Partial<NewShopOrder> = {}) {
  const r = await db.shop.createOrder({
    customer_id: null, email, phone: "+919846012345", full_name: "Anu Mathew",
    shipping_address: { full_name: "Anu Mathew", phone: "+919846012345", line1: "House 1", line2: null, city: "Pala", state: "Kerala", pincode: "686575", country: "IN" },
    items: [{ product_id: product.id, product_name: product.name, product_type: "ready_made", image_url: null, unit_price: 199950, quantity: 1, length_metres: null, size: null, colour: null, stitching: false, stitching_charge: 0, sizing: null, dispatch_type: "in_stock", line_total: 199950 }],
    subtotal: 199950, stitching_total: 0, shipping_fee: 6000, discount: 0, coupon_code: null, total: 205950, is_international: false, customer_notes: null, whatsapp_consent: false, cart_id: null,
    ...extra,
  });
  if (!r.ok) throw new Error(r.error);
  return r;
}
const start = (id: string) => startOnlinePayment(id, orderKey(id));
const order = async (id: string) => (await db.orders.get(id))!;

beforeEach(async () => {
  cf.orders.clear();
  cf.payments.clear();
  cf.created.length = 0;
  cf.down = false;
  jar.clear();
  Object.assign(process.env, { CASHFREE_APP_ID: "TEST_app_id", CASHFREE_SECRET_KEY: SECRET, CASHFREE_ENV: "sandbox", EMAIL_ENABLED: "false", WHATSAPP_ENABLED: "false" });
  await mutateStore((d) => {
    d.orders = [];
    d.order_items = [];
    d.products.forEach((p) => p.status === "published" && (p.stock_qty = Math.max(p.stock_qty, 50)));
  });
  const { products } = await db.shop.products({ limit: 200 });
  product = products.find((x) => x.product_type === "ready_made" && !x.variants.length && !x.colours?.length && !x.sizes.length && !x.is_preorder)!;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await settleNotifications();
  vi.restoreAllMocks();
});

describe("money: paise ↔ rupees", () => {
  it("converts exactly, with at most 2 decimals", () => {
    expect(toRupees(205950)).toBe(2059.5);
    expect(toRupees(100)).toBe(1);
    expect(toRupees(1)).toBe(0.01);
    expect(toRupees(99999999)).toBe(999999.99);
    expect(toPaise(2059.5)).toBe(205950);
    expect(toPaise("2059.50")).toBe(205950);
    expect(toPaise(0.1 + 0.2)).toBe(30); // floating point noise doesn't leak
    expect(toPaise(19.99)).toBe(1999);
    for (const p of [1, 99, 100, 101, 12345, 205950, 1999999]) expect(toPaise(toRupees(p))).toBe(p);
  });

  it("sends Cashfree the order total in rupees", async () => {
    const o = await newOrder();
    const r = await start(o.id);
    expect(r.payment?.mode).toBe("sandbox");
    expect(cf.created[0].order_amount).toBe(2059.5);
    expect(cf.created[0].order_currency).toBe("INR");
    expect(cf.created[0].order_tags?.shop_order).toBe(o.id);
  });
});

describe("configuration", () => {
  it("refuses to start a payment when the keys or the environment are missing or wrong", async () => {
    for (const env of [{ CASHFREE_APP_ID: "" }, { CASHFREE_SECRET_KEY: "" }, { CASHFREE_ENV: "" }, { CASHFREE_ENV: "live" }]) {
      Object.assign(process.env, { CASHFREE_APP_ID: "TEST_app_id", CASHFREE_SECRET_KEY: SECRET, CASHFREE_ENV: "sandbox", ...env });
      expect(cashfreeConfig().ok).toBe(false);
      const o = await newOrder(`cfg${Math.random()}@example.com`);
      expect((await start(o.id)).error).toMatch(/isn't available/);
    }
    expect(cf.created).toHaveLength(0);
  });

  it("turns off the SDK's own error reporting (it would send our errors to Cashfree)", async () => {
    const o = await newOrder();
    await start(o.id);
    expect(cf.analytics.length).toBeGreaterThan(0);
    expect(cf.analytics.every((a) => a === false)).toBe(true);
  });

  it("uses production only when CASHFREE_ENV=production", async () => {
    process.env.CASHFREE_ENV = "production";
    const o = await newOrder();
    expect((await start(o.id)).payment?.mode).toBe("production");
    expect(cf.env.at(-1)).toBe("PRODUCTION");
  });
});

describe("sandbox payments are marked as tests", () => {
  it("an order paid with CASHFREE_ENV=sandbox is a TEST payment (no real money)", async () => {
    const o = await newOrder();
    await start(o.id);
    const cfId = (await order(o.id)).gateway_order_id!;
    pay(cfId);
    await webhook("PAYMENT_SUCCESS_WEBHOOK", cfId);
    const paid = await order(o.id);
    expect(paid.status).toBe("paid");
    expect(paid.gateway_env).toBe("sandbox");
    expect(isTestPayment(paid)).toBe(true);
  });

  it("an order paid with CASHFREE_ENV=production is a real payment", async () => {
    process.env.CASHFREE_ENV = "production";
    const o = await newOrder();
    await start(o.id);
    const cfId = (await order(o.id)).gateway_order_id!;
    pay(cfId);
    await webhook("PAYMENT_SUCCESS_WEBHOOK", cfId);
    const paid = await order(o.id);
    expect(paid.gateway_env).toBe("production");
    expect(isTestPayment(paid)).toBe(false);
  });

  it("cash on delivery and old orders are never TEST payments", () => {
    expect(isTestPayment({ payment_method: "cod", gateway_env: "sandbox" })).toBe(false);
    expect(isTestPayment({ payment_method: "online" })).toBe(false);
  });
});

describe("success", () => {
  it("webhook first, then the customer returns: paid once", async () => {
    const o = await newOrder();
    await start(o.id);
    const cfId = (await order(o.id)).gateway_order_id!;
    const p = pay(cfId);
    expect((await webhook("PAYMENT_SUCCESS_WEBHOOK", cfId)).status).toBe(200);
    const paid = await order(o.id);
    expect(paid.status).toBe("paid");
    expect(paid.payment_method).toBe("online");
    expect(paid.gateway_payment_id).toBe(String(p.cf_payment_id));
    expect(await checkOnlinePayment(o.id, orderKey(o.id))).toEqual({ paid: true });
    expect((await order(o.id)).events?.filter((e) => e.type === "order_paid")).toHaveLength(1);
  });

  it("customer returns first, webhook later: paid once", async () => {
    const o = await newOrder();
    await start(o.id);
    const cfId = (await order(o.id)).gateway_order_id!;
    pay(cfId);
    expect(await checkOnlinePayment(o.id, orderKey(o.id))).toEqual({ paid: true });
    expect((await webhook("PAYMENT_SUCCESS_WEBHOOK", cfId)).status).toBe(200);
    expect((await order(o.id)).events?.filter((e) => e.type === "order_paid")).toHaveLength(1);
  });

  it("the browser's word is never enough: returning without a payment leaves it unpaid", async () => {
    const o = await newOrder();
    await start(o.id);
    expect(await checkOnlinePayment(o.id, orderKey(o.id))).toEqual({ pending: true });
    expect((await order(o.id)).status).toBe("pending_payment");
  });
});

describe("failure, cancel, browser closed", () => {
  it("a failed payment is noted, not paid, and can be tried again with the same Cashfree order", async () => {
    const o = await newOrder();
    await start(o.id);
    const cfId = (await order(o.id)).gateway_order_id!;
    attempt(cfId, "FAILED");
    expect((await webhook("PAYMENT_FAILED_WEBHOOK", cfId)).status).toBe(200);
    const after = await order(o.id);
    expect(after.status).toBe("pending_payment");
    expect(after.events?.some((e) => e.type === "payment_failed")).toBe(true);
    await start(o.id);
    expect(cf.created).toHaveLength(1); // retried on the same, still ACTIVE, Cashfree order
  });

  it("the customer closes the window (user dropped): unpaid, can pay again", async () => {
    const o = await newOrder();
    await start(o.id);
    const cfId = (await order(o.id)).gateway_order_id!;
    attempt(cfId, "USER_DROPPED");
    expect((await webhook("PAYMENT_USER_DROPPED_WEBHOOK", cfId)).status).toBe(200);
    expect((await order(o.id)).status).toBe("pending_payment");
    pay(cfId);
    expect(await checkOnlinePayment(o.id, orderKey(o.id))).toEqual({ paid: true });
  });

  it("browser closed midway and no webhook ever arrives: the server re-check records the payment", async () => {
    const o = await newOrder();
    await start(o.id);
    pay((await order(o.id)).gateway_order_id!);
    expect((await order(o.id)).status).toBe("pending_payment");
    const r = await reconcilePendingPayments();
    expect(r.paid).toBe(1);
    expect((await order(o.id)).status).toBe("paid");
    expect((await reconcilePendingPayments()).paid).toBe(0); // nothing twice
  });

  it("a failed event never undoes a paid order, even when it arrives late or out of order", async () => {
    const o = await newOrder();
    await start(o.id);
    const cfId = (await order(o.id)).gateway_order_id!;
    attempt(cfId, "FAILED");
    pay(cfId);
    await webhook("PAYMENT_SUCCESS_WEBHOOK", cfId);
    await webhook("PAYMENT_FAILED_WEBHOOK", cfId);
    await webhook("PAYMENT_USER_DROPPED_WEBHOOK", cfId);
    const after = await order(o.id);
    expect(after.status).toBe("paid");
    expect(after.events?.some((e) => e.type === "payment_failed")).toBe(false);
  });
});

describe("webhook security", () => {
  it("refuses a wrong signature, a changed body, a missing header, and does nothing", async () => {
    const o = await newOrder();
    await start(o.id);
    const cfId = (await order(o.id)).gateway_order_id!;
    pay(cfId);
    expect((await webhook("PAYMENT_SUCCESS_WEBHOOK", cfId, { secret: "not-the-secret" })).status).toBe(400);
    expect((await webhook("PAYMENT_SUCCESS_WEBHOOK", cfId, { tamper: (b) => b.replace('"SUCCESS"', '"SUCCESS" ') })).status).toBe(400);
    const r = await webhookPost(new Request("https://shop.example/api/webhooks/cashfree", { method: "POST", body: "{}" }));
    expect(r.status).toBe(400);
    expect((await order(o.id)).status).toBe("pending_payment");
  });

  it("verifies against the raw body exactly as sent (170.00 must not become 170)", () => {
    const raw = '{"data":{"order":{"order_amount":170.00}}}';
    const ts = "1735000000";
    const sig = createHmac("sha256", SECRET).update(ts + raw).digest("base64");
    expect(verifyCashfreeWebhook(raw, sig, ts)).toBe(true);
    expect(verifyCashfreeWebhook(JSON.stringify(JSON.parse(raw)), sig, ts)).toBe(false);
    expect(verifyCashfreeWebhook(raw, sig, "1735000001")).toBe(false);
    expect(verifyCashfreeWebhook(raw, "short", ts)).toBe(false);
  });

  it("a genuine webhook can't mark paid an order Cashfree doesn't report as PAID", async () => {
    const o = await newOrder();
    await start(o.id);
    const cfId = (await order(o.id)).gateway_order_id!;
    expect((await webhook("PAYMENT_SUCCESS_WEBHOOK", cfId)).status).toBe(200); // signed, but Cashfree says ACTIVE
    expect((await order(o.id)).status).toBe("pending_payment");
  });
});

describe("amount and currency must match", () => {
  it("wrong amount: not confirmed, shop alerted", async () => {
    const o = await newOrder();
    await start(o.id);
    const cfId = (await order(o.id)).gateway_order_id!;
    pay(cfId, { order_amount: 1, payment_amount: 1 });
    await webhook("PAYMENT_SUCCESS_WEBHOOK", cfId);
    expect((await order(o.id)).status).toBe("pending_payment");
    expect(await checkOnlinePayment(o.id, orderKey(o.id))).toMatchObject({ error: expect.stringMatching(/contact us/i) });
  });

  it("wrong currency or a payment of another amount: not confirmed", async () => {
    const a = await newOrder("a@example.com");
    await start(a.id);
    pay((await order(a.id)).gateway_order_id!, { order_currency: "USD", payment_currency: "USD" });
    const b = await newOrder("b@example.com");
    await start(b.id);
    pay((await order(b.id)).gateway_order_id!, { payment_amount: 10 });
    await reconcilePendingPayments();
    expect((await order(a.id)).status).toBe("pending_payment");
    expect((await order(b.id)).status).toBe("pending_payment");
  });

  it("an order that belongs to another shop order is never used", async () => {
    const o = await newOrder();
    await start(o.id);
    const cfId = (await order(o.id)).gateway_order_id!;
    cf.orders.get(cfId)!.order_tags = { shop_order: "00000000-0000-4000-8000-000000000000" };
    pay(cfId);
    expect((await confirmFromCashfree(o.id)).status).not.toBe("paid");
    expect((await order(o.id)).status).toBe("pending_payment");
  });
});

describe("duplicates, parallel requests, retries", () => {
  it("the same success webhook three times and in parallel with the return: paid once", async () => {
    const o = await newOrder();
    await start(o.id);
    const cfId = (await order(o.id)).gateway_order_id!;
    pay(cfId);
    const results = await Promise.all([webhook("PAYMENT_SUCCESS_WEBHOOK", cfId), webhook("PAYMENT_SUCCESS_WEBHOOK", cfId), checkOnlinePayment(o.id, orderKey(o.id)), reconcilePendingPayments(), webhook("PAYMENT_SUCCESS_WEBHOOK", cfId)]);
    expect((results[0] as Response).status).toBe(200);
    const after = await order(o.id);
    expect(after.status).toBe("paid");
    expect(after.events?.filter((e) => e.type === "order_paid")).toHaveLength(1);
    const items = new Set(after.items.map((i) => i.id));
    const stock = (await readStore()).stock_movements.filter((m) => m.reason === "sale" && items.has(m.order_item_id ?? ""));
    expect(stock).toHaveLength(1); // stock taken once
  });

  it("two 'Pay online' presses at once create one Cashfree order", async () => {
    const o = await newOrder();
    const [r1, r2, r3] = await Promise.all([start(o.id), start(o.id), start(o.id)]);
    expect(cf.created).toHaveLength(1);
    for (const r of [r1, r2, r3]) expect(r.payment?.sessionId).toBe(cf.created[0].payment_session_id);
  });

  it("an expired session: a new Cashfree order only after the old one expired, and never while it could still be paid", async () => {
    const o = await newOrder();
    await start(o.id);
    const first = (await order(o.id)).gateway_order_id!;
    await start(o.id);
    expect(cf.created).toHaveLength(1);
    cf.orders.get(first)!.order_status = "EXPIRED";
    const r = await start(o.id);
    expect(cf.created).toHaveLength(2);
    const second = (await order(o.id)).gateway_order_id!;
    expect(second).not.toBe(first);
    expect(r.payment?.sessionId).toBe(cf.orders.get(second)!.payment_session_id);
    expect((await order(o.id)).gateway_order_ids).toEqual([first, second]);
  });

  it("paid on an old (expired) attempt and a new one: confirmed once, the second payment flagged for refund", async () => {
    const o = await newOrder();
    await start(o.id);
    const first = (await order(o.id)).gateway_order_id!;
    cf.orders.get(first)!.order_status = "EXPIRED";
    await start(o.id);
    const second = (await order(o.id)).gateway_order_id!;
    pay(second);
    pay(first); // late success on the expired attempt
    await reconcilePendingPayments();
    await webhook("PAYMENT_SUCCESS_WEBHOOK", first);
    const after = await order(o.id);
    expect(after.status).toBe("paid");
    expect(after.admin_notes).toMatch(/refund/i);
  });

  it("each attempt's Cashfree expiry matches the 20-minute hold (within a minute)", async () => {
    const o = await newOrder();
    const t = Date.now();
    await start(o.id);
    const exp = new Date(cf.created[0].order_expiry_time!).getTime();
    expect(Math.abs(exp - (t + 20 * 60_000))).toBeLessThan(60_000);
  });
});

describe("late payments and closed orders", () => {
  it("money for a cancelled order is kept as a note and the shop is told (never re-opened)", async () => {
    const o = await newOrder();
    await start(o.id);
    const cfId = (await order(o.id)).gateway_order_id!;
    await db.orders.update(o.id, { status: "cancelled" });
    pay(cfId);
    await webhook("PAYMENT_SUCCESS_WEBHOOK", cfId);
    const after = await order(o.id);
    expect(after.status).toBe("cancelled");
    expect(after.admin_notes).toMatch(/refund/i);
  });

  it("H-2 still holds: no Cashfree order when the coupon was used up meanwhile", async () => {
    await db.coupons.save({ code: "CFONE", type: "flat", value: 1000, min_order: 0, max_discount: null, usage_limit: 1, is_active: true, starts_at: null, ends_at: null } as never);
    const o = await newOrder("x@example.com", { coupon_code: "CFONE", discount: 1000, total: 204950 });
    await mutateStore((d) => void (d.coupons.find((c) => c.code === "CFONE")!.used_count = 1));
    expect((await start(o.id)).error).toMatch(/CFONE has just been fully used/);
    expect(cf.created).toHaveLength(0);
  });

  it("cash on delivery still works and never touches Cashfree", async () => {
    await db.settings.save({ ...(await db.settings.get()), cod_enabled: true, cod_fee: 0, cod_max_order: null });
    const o = await newOrder();
    expect(await placeCodOrder(o.id, orderKey(o.id))).toEqual({ ok: true });
    expect((await order(o.id)).payment_method).toBe("cod");
    expect(cf.created).toHaveLength(0);
  });
});

describe("switching to cash on delivery after opening the Cashfree window", () => {
  beforeEach(async () => db.settings.save({ ...(await db.settings.get()), cod_enabled: true, cod_fee: 0, cod_max_order: null }));

  it("ends the open Cashfree order first, so the customer can't also pay online", async () => {
    const o = await newOrder();
    await start(o.id);
    const cfId = (await order(o.id)).gateway_order_id!;
    expect(await placeCodOrder(o.id, orderKey(o.id))).toEqual({ ok: true });
    expect(cf.orders.get(cfId)!.order_status).toBe("TERMINATED");
    expect((await order(o.id)).payment_method).toBe("cod");
  });

  it("if it was already paid online, it is confirmed as online and COD is not used", async () => {
    const o = await newOrder();
    await start(o.id);
    pay((await order(o.id)).gateway_order_id!);
    expect(await placeCodOrder(o.id, orderKey(o.id))).toEqual({ ok: true });
    const after = await order(o.id);
    expect(after.status).toBe("paid");
    expect(after.payment_method).toBe("online");
  });

  it("if Cashfree can't be reached, COD waits (no risk of two payments)", async () => {
    const o = await newOrder();
    await start(o.id);
    cf.down = true;
    expect((await placeCodOrder(o.id, orderKey(o.id))).error).toMatch(/try again/i);
    expect((await order(o.id)).status).toBe("pending_payment");
  });
});

describe("Cashfree is down", () => {
  it("starting a payment says so, nothing exists at Cashfree, and the next try works with one Cashfree order", async () => {
    const o = await newOrder();
    cf.down = true;
    expect((await start(o.id)).error).toMatch(/Could not start the payment/);
    expect(cf.created).toHaveLength(0);
    expect((await order(o.id)).status).toBe("pending_payment");
    cf.down = false;
    const r = await start(o.id);
    expect(r.payment?.sessionId).toBeTruthy();
    expect(cf.created).toHaveLength(1);
    expect(cf.created[0].order_id).toBe((await order(o.id)).gateway_order_id); // the id recorded before the outage
  });

  it("a webhook answers 500 so Cashfree sends it again later, and the re-check skips quietly", async () => {
    const o = await newOrder();
    await start(o.id);
    const cfId = (await order(o.id)).gateway_order_id!;
    pay(cfId);
    cf.down = true;
    expect((await webhook("PAYMENT_SUCCESS_WEBHOOK", cfId)).status).toBe(500);
    expect((await reconcilePendingPayments()).errors).toBeGreaterThan(0);
    expect((await order(o.id)).status).toBe("pending_payment");
    cf.down = false;
    expect((await webhook("PAYMENT_SUCCESS_WEBHOOK", cfId)).status).toBe(200);
    expect((await order(o.id)).status).toBe("paid");
  });
});

describe("old orders", () => {
  it("orders paid through Razorpay before the switch stay readable", async () => {
    const o = await newOrder();
    await mutateStore((d) => {
      const x = d.orders.find((y) => y.id === o.id)! as unknown as Record<string, unknown>;
      Object.assign(x, { status: "paid", payment_method: "online", razorpay_order_id: "order_OLD1", razorpay_payment_id: "pay_OLD1" });
    });
    const x = await order(o.id);
    expect(x.status).toBe("paid");
    expect(x.razorpay_payment_id).toBe("pay_OLD1");
  });
});
