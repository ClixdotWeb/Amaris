import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Fixes from the production audit (docs: Amaris-Production-Audit-2026-12-28): coupon limits, order status races,
 * reused unpaid orders, paid_at, admin sessions tied to the password, and cross-site checkout requests.
 * Runs on a throw-away development store in a temporary folder (tests/setup.ts). Messages are switched off.
 */

// A cookie jar and request headers the code under test can read and write
const jar = vi.hoisted(() => new Map<string, string>());
const reqHeaders = vi.hoisted(() => ({ value: new Headers() }));
vi.mock("next/headers", () => ({
  headers: async () => reqHeaders.value,
  cookies: async () => ({
    get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined),
    set: (n: string, v: string) => void jar.set(n, v),
    delete: (n: string) => void jar.delete(n),
  }),
}));

// Cashfree is never contacted: a fake SDK that records the orders it would have created
const rzp = vi.hoisted(() => ({ created: [] as { order_id: string; order_amount: number; order_currency: string; order_tags: Record<string, string> }[] }));
vi.mock("cashfree-pg", () => {
  const byId = (id: string) => rzp.created.find((o) => o.order_id === id);
  const entity = (o: (typeof rzp.created)[number]) => ({ ...o, order_status: "ACTIVE", payment_session_id: `session_fake_${o.order_id}` });
  class Cashfree {
    async PGCreateOrder(req: (typeof rzp.created)[number]) {
      if (byId(req.order_id)) throw Object.assign(new Error("409"), { response: { status: 409, data: { code: "order_already_exists" } } });
      rzp.created.push(req);
      return { data: entity(req) };
    }
    async PGFetchOrder(id: string) {
      const o = byId(id);
      if (!o) throw Object.assign(new Error("404"), { response: { status: 404, data: { code: "order_not_found" } } });
      return { data: entity(o) };
    }
    async PGOrderFetchPayments() {
      return { data: [] };
    }
  }
  return { Cashfree, CFEnvironment: { SANDBOX: "SANDBOX", PRODUCTION: "PRODUCTION" } };
});

import { db } from "@/lib/db";
import { mutateStore, readStore } from "@/lib/db/store";
import { confirmOrder } from "@/lib/payments";
import { settleNotifications } from "@/lib/notifications";
import { salesAt } from "@/lib/admin/orderStatus";
import { ADMIN_COOKIE, createSessionToken, passwordFingerprint, verifySessionToken } from "@/lib/admin/session";
import { getAdmin } from "@/lib/admin/guard";
import { hashPassword } from "@/lib/passwords";
import { ORDERS_COOKIE, addToOrdersCookie, orderKey } from "@/lib/customer/tokens";
import { checkCoupon, currentPrices } from "@/app/(shop)/cart/actions";
import { placeCodOrder, startOnlinePayment } from "@/app/(shop)/checkout/pay/actions";
import { POST as createOrderPost } from "@/app/api/checkout/create-order/route";
import { POST as cartPost } from "@/app/api/cart/route";
import type { NewShopOrder } from "@/lib/db";
import type { ProductWithRelations } from "@/types";

let product: ProductWithRelations;

async function plainProduct() {
  const { products } = await db.shop.products({ limit: 200 });
  const p = products.find((x) => x.product_type === "ready_made" && !x.variants.length && !x.colours?.length && !x.sizes.length && !x.is_preorder);
  if (!p) throw new Error("No plain ready-made product in the sample store");
  return p;
}

function order(email: string, extra: Partial<NewShopOrder> = {}): NewShopOrder {
  return {
    customer_id: null,
    email,
    phone: "+919846012345",
    full_name: "Anu Mathew",
    shipping_address: { full_name: "Anu Mathew", phone: "+919846012345", line1: "House 1", line2: null, city: "Pala", state: "Kerala", pincode: "686575", country: "IN" },
    items: [
      {
        product_id: product.id, product_name: product.name, product_type: product.product_type, image_url: null, unit_price: 100000, quantity: 1,
        length_metres: null, size: null, colour: null, stitching: false, stitching_charge: 0, sizing: null, dispatch_type: "in_stock", line_total: 100000,
      },
    ],
    subtotal: 100000, stitching_total: 0, shipping_fee: 6000, discount: 0, coupon_code: null, total: 106000, is_international: false,
    customer_notes: null, whatsapp_consent: false, cart_id: null,
    ...extra,
  };
}

async function addCoupon(code: string, usage_limit: number | null) {
  const r = await db.coupons.save({
    code, type: "flat", value: 10000, min_order: 0, max_discount: null, usage_limit, is_active: true, starts_at: null, ends_at: null,
  } as Parameters<typeof db.coupons.save>[0]);
  if (!r.ok) throw new Error(r.error);
}
const usedCount = async (code: string) => (await readStore()).coupons.find((c) => c.code === code)!.used_count;
const withCoupon = (email: string, code: string) => order(email, { coupon_code: code, discount: 10000, total: 96000 });

beforeEach(async () => {
  jar.clear();
  reqHeaders.value = new Headers();
  Object.assign(process.env, { EMAIL_ENABLED: "false", WHATSAPP_ENABLED: "false", CASHFREE_APP_ID: "TEST_app", CASHFREE_SECRET_KEY: "test_secret", CASHFREE_ENV: "sandbox" });
  await mutateStore((d) => {
    d.products.forEach((p) => p.status === "published" && (p.stock_qty = Math.max(p.stock_qty, 50)));
    d.orders = [];
    d.order_items = [];
    d.coupons = [];
  });
  await db.settings.save({ ...(await db.settings.get()), cod_enabled: true, cod_fee: 0, cod_max_order: null });
  product = await plainProduct();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await settleNotifications();
  vi.restoreAllMocks();
});

describe("D-P2-1 coupon usage limit", () => {
  it("counts other customers who are paying with the code right now", async () => {
    await addCoupon("ONCE", 1);
    expect((await db.shop.createOrder(withCoupon("a@example.com", "ONCE"))).ok).toBe(true);
    const b = await db.shop.createOrder(withCoupon("b@example.com", "ONCE"));
    expect(b).toEqual({ ok: false, error: "Coupon ONCE: This code has been fully used." });
    // The same customer placing it again isn't blocked by their own unpaid order
    expect((await db.shop.createOrder(withCoupon("a@example.com", "ONCE"))).ok).toBe(true);
  });

  it("lets only one of two simultaneous checkouts use a single-use code", async () => {
    await addCoupon("RACE", 1);
    const results = await Promise.all(["x@example.com", "y@example.com", "z@example.com"].map((e) => db.shop.createOrder(withCoupon(e, "RACE"))));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it("refuses new orders once the paid uses reach the limit; unlimited codes are never used up", async () => {
    await addCoupon("TWICE", 2);
    await addCoupon("FREE", null);
    for (const e of ["p1@example.com", "p2@example.com"]) {
      const r = await db.shop.createOrder(withCoupon(e, "TWICE"));
      if (!r.ok) throw new Error(r.error);
      await confirmOrder(r.id, `pay_${e}`);
    }
    expect(await usedCount("TWICE")).toBe(2);
    expect((await db.shop.createOrder(withCoupon("p3@example.com", "TWICE"))).ok).toBe(false);
    for (const e of ["f1@example.com", "f2@example.com", "f3@example.com"]) expect((await db.shop.createOrder(withCoupon(e, "FREE"))).ok).toBe(true);
  });

  it("keeps an online payment made at the discount, but notes it; cash on delivery is refused", async () => {
    await addCoupon("LATE", 1);
    const online = await db.shop.createOrder(withCoupon("o@example.com", "LATE"));
    const codOrder = await db.shop.createOrder(withCoupon("o@example.com", "LATE"));
    if (!online.ok || !codOrder.ok) throw new Error("orders not created");
    await mutateStore((d) => void (d.coupons.find((c) => c.code === "LATE")!.used_count = 1)); // used up elsewhere meanwhile

    const paid = await db.shop.payOrder(online.id, "pay_late");
    expect(paid.status).toBe("paid");
    expect(paid.status === "paid" && paid.couponOver).toBe("LATE");
    expect((await db.orders.get(online.id))!.admin_notes).toMatch(/beyond its limit/);
    expect(await usedCount("LATE")).toBe(2);

    // The customer's "Place order (cash on delivery)" button, opened with the order email's signed link
    expect(await placeCodOrder(codOrder.id, orderKey(codOrder.id))).toEqual({ error: "Coupon LATE has just been fully used. Please place the order again without it." });
    expect((await db.orders.get(codOrder.id))!.status).toBe("pending_payment");
    expect(await usedCount("LATE")).toBe(2);
  });
});

describe("D-P2-6 order status changes", () => {
  async function paidOrder() {
    const r = await db.shop.createOrder(order("s@example.com"));
    if (!r.ok) throw new Error(r.error);
    await confirmOrder(r.id, `pay_${r.id}`);
    return r.id;
  }

  it("refuses a change when the order moved on since the admin looked", async () => {
    const id = await paidOrder();
    expect(await db.orders.update(id, { status: "cancelled" }, { expectStatus: "paid" })).not.toBeNull();
    expect(await db.orders.update(id, { status: "dispatched", consignment_number: "EK123456789IN" }, { expectStatus: "paid" })).toBeNull();
    expect((await db.orders.get(id))!.status).toBe("cancelled");
  });

  it("refuses moves that aren't allowed even without expectStatus", async () => {
    const id = await paidOrder();
    await db.orders.update(id, { status: "cancelled" });
    expect(await db.orders.update(id, { status: "dispatched" })).toBeNull();
    expect(await db.orders.update(id, { status: "paid" })).toBeNull();
    expect((await db.orders.get(id))!.status).toBe("cancelled");
    // Notes on a closed order can still be saved
    expect((await db.orders.update(id, { admin_notes: "called the customer" }))!.admin_notes).toBe("called the customer");
  });

  it("lets exactly one of two simultaneous admin actions win", async () => {
    const id = await paidOrder();
    const [cancel, dispatch] = await Promise.all([
      db.orders.update(id, { status: "cancelled" }, { expectStatus: "paid" }),
      db.orders.update(id, { status: "dispatched", consignment_number: "EK123456789IN" }, { expectStatus: "paid" }),
    ]);
    expect([cancel, dispatch].filter(Boolean)).toHaveLength(1);
    const final = (await db.orders.get(id))!;
    expect(final.status).toBe(cancel ? "cancelled" : "dispatched");
  });
});

describe("D-P2-8 paid_at", () => {
  it("keeps the time the order was placed and records the payment time separately", async () => {
    const r = await db.shop.createOrder(order("t@example.com"));
    if (!r.ok) throw new Error(r.error);
    const placed = (await db.orders.get(r.id))!.created_at;
    expect((await db.orders.get(r.id))!.paid_at).toBeNull();
    await new Promise((ok) => setTimeout(ok, 5));
    await confirmOrder(r.id, "pay_t");
    const o = (await db.orders.get(r.id))!;
    expect(o.created_at).toBe(placed);
    expect(o.paid_at! > placed).toBe(true);
    expect(salesAt(o)).toBe(o.paid_at);
    // Sales reports and "orders since" count it by its payment time
    expect((await db.orders.createdSince(o.paid_at!)).map((x) => x.id)).toContain(r.id);
    const rep = await db.reports.sales(new Date(Date.now() - 86_400_000).toISOString(), new Date(Date.now() + 60_000).toISOString());
    expect(rep.byDay.reduce((n, d) => n + d.orders, 0)).toBe(1);
  });

  it("reads orders paid before paid_at existed from created_at", () => {
    expect(salesAt({ created_at: "2026-11-01T10:00:00.000Z" })).toBe("2026-11-01T10:00:00.000Z");
    expect(salesAt({ created_at: "2026-11-01T10:00:00.000Z", paid_at: null })).toBe("2026-11-01T10:00:00.000Z");
  });
});

/** Makes an unpaid order older than the 20-minute hold, as if the customer walked away. */
const ageOrder = (id: string, minutes = 25) =>
  mutateStore((d) => void (d.orders.find((o) => o.id === id)!.created_at = new Date(Date.now() - minutes * 60_000).toISOString()));
const setStock = (qty: number) => mutateStore((d) => void (d.products.find((p) => p.id === product.id)!.stock_qty = qty));

describe("H-1 a reused order respects other customers' holds", () => {
  it("is not handed back when someone else now holds the last piece", async () => {
    await setStock(1);
    const x = await db.shop.createOrder(order("x@example.com", { checkout_hash: "hx" }));
    if (!x.ok) throw new Error(x.error);
    await ageOrder(x.id);
    expect((await db.shop.createOrder(order("y@example.com"))).ok).toBe(true); // Y holds the last piece now
    const again = await db.shop.createOrder(order("x@example.com", { checkout_hash: "hx", reuse_ids: [x.id] }));
    expect(again.ok).toBe(false);
    expect(!again.ok && again.error).toMatch(/not have enough stock/);
  });

  it("is not handed back when someone else now holds the single-use coupon", async () => {
    await addCoupon("SOLO", 1);
    const x = await db.shop.createOrder({ ...withCoupon("x@example.com", "SOLO"), checkout_hash: "hc" });
    if (!x.ok) throw new Error(x.error);
    await ageOrder(x.id);
    expect((await db.shop.createOrder(withCoupon("y@example.com", "SOLO"))).ok).toBe(true);
    const again = await db.shop.createOrder({ ...withCoupon("x@example.com", "SOLO"), checkout_hash: "hc", reuse_ids: [x.id] });
    expect(again).toEqual({ ok: false, error: "Coupon SOLO: This code has been fully used." });
  });

  it("is still handed back when nothing is held by anyone else (its own order doesn't count against it)", async () => {
    await setStock(1);
    await addCoupon("MINE", 1);
    const x = await db.shop.createOrder({ ...withCoupon("x@example.com", "MINE"), checkout_hash: "hm" });
    if (!x.ok) throw new Error(x.error);
    await ageOrder(x.id);
    const again = await db.shop.createOrder({ ...withCoupon("x@example.com", "MINE"), checkout_hash: "hm", reuse_ids: [x.id] });
    expect(again).toMatchObject({ ok: true, id: x.id, reused: true });
  });

  it("in parallel: the returning customer and a new customer can't both get the last piece", async () => {
    await setStock(1);
    const x = await db.shop.createOrder(order("x@example.com", { checkout_hash: "hp" }));
    if (!x.ok) throw new Error(x.error);
    await ageOrder(x.id);
    const results = await Promise.all([
      db.shop.createOrder(order("x@example.com", { checkout_hash: "hp", reuse_ids: [x.id] })),
      db.shop.createOrder(order("y@example.com")),
      db.shop.createOrder(order("z@example.com")),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });
});

describe("H-2 online payment only while the coupon and stock are still free", () => {
  beforeEach(() => void (rzp.created.length = 0));

  it("refuses to open the payment when the coupon reached its limit meanwhile", async () => {
    await addCoupon("PAYONE", 1);
    const x = await db.shop.createOrder(withCoupon("x@example.com", "PAYONE"));
    if (!x.ok) throw new Error(x.error);
    await mutateStore((d) => void (d.coupons.find((c) => c.code === "PAYONE")!.used_count = 1));
    expect(await startOnlinePayment(x.id, orderKey(x.id))).toEqual({ error: "Coupon PAYONE has just been fully used. Please place the order again without it." });
    expect(rzp.created).toHaveLength(0);
  });

  it("refuses when another customer now holds the single-use coupon", async () => {
    await addCoupon("PAYHELD", 1);
    const x = await db.shop.createOrder(withCoupon("x@example.com", "PAYHELD"));
    if (!x.ok) throw new Error(x.error);
    await ageOrder(x.id);
    expect((await db.shop.createOrder(withCoupon("y@example.com", "PAYHELD"))).ok).toBe(true);
    expect((await startOnlinePayment(x.id, orderKey(x.id))).error).toMatch(/PAYHELD has just been fully used/);
    expect(rzp.created).toHaveLength(0);
  });

  it("refuses when the stock is now held by another customer", async () => {
    await setStock(1);
    const x = await db.shop.createOrder(order("x@example.com"));
    if (!x.ok) throw new Error(x.error);
    await ageOrder(x.id);
    expect((await db.shop.createOrder(order("y@example.com"))).ok).toBe(true);
    expect((await startOnlinePayment(x.id, orderKey(x.id))).error).toMatch(/just sold out/);
    expect(rzp.created).toHaveLength(0);
  });

  it("opens the payment when all is free, and holds the items and coupon again while the customer pays", async () => {
    await setStock(1);
    await addCoupon("FREEPAY", 1);
    const x = await db.shop.createOrder(withCoupon("x@example.com", "FREEPAY"));
    if (!x.ok) throw new Error(x.error);
    await ageOrder(x.id);
    const r = await startOnlinePayment(x.id, orderKey(x.id));
    expect(r.payment?.sessionId).toMatch(/^session_fake_/);
    expect(rzp.created[0]).toMatchObject({ order_amount: 960, order_currency: "INR" }); // ₹960.00 for 96000 paise
    // While the Cashfree window is open, nobody else can take them
    expect((await db.shop.createOrder(order("y@example.com"))).ok).toBe(false);
    expect((await db.shop.createOrder(withCoupon("z@example.com", "FREEPAY"))).ok).toBe(false);
    // Opening it again reuses the same Cashfree order
    expect((await startOnlinePayment(x.id, orderKey(x.id))).payment?.sessionId).toBe(r.payment?.sessionId);
    expect(rzp.created).toHaveLength(1);
  });

  it("in parallel: opening the payment and another customer's checkout can't both take the last piece", async () => {
    await setStock(1);
    const x = await db.shop.createOrder(order("x@example.com"));
    if (!x.ok) throw new Error(x.error);
    await ageOrder(x.id);
    const [pay, y] = await Promise.all([startOnlinePayment(x.id, orderKey(x.id)), db.shop.createOrder(order("y@example.com"))]);
    expect([!!pay.payment, y.ok].filter(Boolean)).toHaveLength(1);
  });
});

describe("A hold can't be restarted for ever (stock / coupon blocking)", () => {
  /** Placed `placedMin` minutes ago, its last hold started `heldMin` minutes ago (ended). */
  const ageTo = (id: string, placedMin: number, heldMin: number) =>
    mutateStore((d) => {
      const o = d.orders.find((x) => x.id === id)!;
      o.created_at = new Date(Date.now() - placedMin * 60_000).toISOString();
      o.held_at = new Date(Date.now() - heldMin * 60_000).toISOString();
    });

  it("opening the payment again 50 minutes after placing doesn't hold the last piece again", async () => {
    await setStock(1);
    const x = await db.shop.createOrder(order("x@example.com"));
    if (!x.ok) throw new Error(x.error);
    await ageTo(x.id, 50, 25);
    expect(await db.shop.holdForPayment(x.id)).toEqual({ ok: true }); // may still pay while nobody else holds it
    expect((await db.shop.createOrder(order("y@example.com"))).ok).toBe(true); // …but it no longer blocks others
  });

  it("placing it again 50 minutes later doesn't hold the single-use coupon again", async () => {
    await addCoupon("LONGHOLD", 1);
    const x = await db.shop.createOrder({ ...withCoupon("x@example.com", "LONGHOLD"), checkout_hash: "hl" });
    if (!x.ok) throw new Error(x.error);
    await ageTo(x.id, 50, 25);
    expect(await db.shop.createOrder({ ...withCoupon("x@example.com", "LONGHOLD"), checkout_hash: "hl", reuse_ids: [x.id] })).toMatchObject({ ok: true, id: x.id });
    expect((await db.shop.createOrder(withCoupon("y@example.com", "LONGHOLD"))).ok).toBe(true);
  });

  it("within 40 minutes of placing, the hold still restarts (normal retry)", async () => {
    await setStock(1);
    const x = await db.shop.createOrder(order("x@example.com"));
    if (!x.ok) throw new Error(x.error);
    await ageTo(x.id, 30, 25);
    expect(await db.shop.holdForPayment(x.id)).toEqual({ ok: true });
    expect((await db.shop.createOrder(order("y@example.com"))).ok).toBe(false);
  });
});

describe("M-1 double click on Continue to payment", () => {
  const A1 = "attempt-aaaaaaaaaaaaaaaaaaaa";
  it("two requests at the same moment from one checkout give one order", async () => {
    const [a, b] = await Promise.all([
      db.shop.createOrder(order("dbl@example.com", { checkout_hash: "hd", attempt_id: A1 })),
      db.shop.createOrder(order("dbl@example.com", { checkout_hash: "hd", attempt_id: A1 })),
    ]);
    expect(a.ok && b.ok && a.id === b.id).toBe(true);
    expect((await readStore()).orders).toHaveLength(1);
  });

  it("never hands one person's order to another because the email (and cart) match", async () => {
    const a = await db.shop.createOrder(order("same@example.com", { checkout_hash: "hs", attempt_id: A1 }));
    const b = await db.shop.createOrder(order("same@example.com", { checkout_hash: "hs", attempt_id: "attempt-bbbbbbbbbbbbbbbbbbbb" }));
    const c = await db.shop.createOrder(order("same@example.com", { checkout_hash: "hs" }));
    expect(a.ok && b.ok && c.ok).toBe(true);
    expect(new Set([a, b, c].map((r) => r.ok && r.id)).size).toBe(3);
  });

  it("the same attempt with a different email or checkout is a new order", async () => {
    const a = await db.shop.createOrder(order("one@example.com", { checkout_hash: "h1", attempt_id: A1 }));
    const b = await db.shop.createOrder(order("two@example.com", { checkout_hash: "h1", attempt_id: A1 }));
    const c = await db.shop.createOrder(order("one@example.com", { checkout_hash: "h2", attempt_id: A1 }));
    expect(new Set([a, b, c].map((r) => r.ok && r.id)).size).toBe(3);
  });

  it("the checkout route: two parallel posts from one checkout give one order; an invalid attempt id is refused", async () => {
    const headers = { "content-type": "application/json", origin: "https://shop.example.com", host: "shop.example.com" };
    const body = {
      items: [{ productId: product.id, quantity: 1 }],
      address: { full_name: "Anu Mathew", phone: "9846012345", line1: "House 1", city: "Pala", state: "Kerala", pincode: "686575", country: "IN" },
      email: "twice@example.com", acceptedPolicies: true, confirmedAddress: true, attemptId: "c1a2b3c4d5e6f7a8b9c0d1e2",
    };
    const post = (b: unknown) => createOrderPost(new Request("https://shop.example.com/api/checkout/create-order", { method: "POST", headers, body: JSON.stringify(b) }));
    const [r1, r2] = await Promise.all([post(body), post(body)]);
    const [o1, o2] = (await Promise.all([r1.json(), r2.json()])) as { orderId: string }[];
    expect(o1.orderId).toBe(o2.orderId);
    expect((await post({ ...body, attemptId: "bad id!" })).status).toBe(400);
  });
});

describe("M-6 the cart's coupon preview uses the same hold rule", () => {
  it("says a single-use code is used up while another customer is paying with it", async () => {
    await addCoupon("PREVIEW", 1);
    expect((await checkCoupon("PREVIEW", 100000)).ok).toBe(true);
    const y = await db.shop.createOrder(withCoupon("y@example.com", "PREVIEW"));
    expect(y.ok).toBe(true);
    expect(await checkCoupon("PREVIEW", 100000)).toEqual({ ok: false, error: "This code has been fully used." });
  });

  it("this browser's own unpaid order with the code doesn't count against it", async () => {
    await addCoupon("MINEONLY", 1);
    const x = await db.shop.createOrder(withCoupon("x@example.com", "MINEONLY"));
    if (!x.ok) throw new Error(x.error);
    jar.set(ORDERS_COOKIE, await addToOrdersCookie(undefined, x.id));
    expect((await checkCoupon("MINEONLY", 100000)).ok).toBe(true);
  });

  it("a hold that ended (20 minutes) no longer blocks the preview", async () => {
    await addCoupon("OLDHOLD", 1);
    const y = await db.shop.createOrder(withCoupon("y@example.com", "OLDHOLD"));
    if (!y.ok) throw new Error(y.error);
    await ageOrder(y.id);
    expect((await checkCoupon("OLDHOLD", 100000)).ok).toBe(true);
  });
});

describe("L-1 the cart shows today's prices", () => {
  it("returns the current price per cart line (regular, then sale), and nothing for unknown products", async () => {
    await mutateStore((d) => {
      const p = d.products.find((x) => x.id === product.id)!;
      p.price = 250000;
      p.sale_price = null;
    });
    const lines = [{ key: "k1", productId: product.id }, { key: "gone", productId: "00000000-0000-4000-8000-000000000000" }];
    expect(await currentPrices(lines)).toEqual({ k1: { unitPrice: 250000, stitchingCharge: 0 } });
    await mutateStore((d) => void (d.products.find((x) => x.id === product.id)!.sale_price = 199900));
    expect((await currentPrices(lines)).k1.unitPrice).toBe(199900);
  });
});

describe("D-P2-7 reusing an unpaid order", () => {
  it("returns the same unpaid order for the same checkout from the same browser", async () => {
    const first = await db.shop.createOrder(order("r@example.com", { checkout_hash: "h1" }));
    if (!first.ok) throw new Error(first.error);
    const again = await db.shop.createOrder(order("r@example.com", { checkout_hash: "h1", reuse_ids: [first.id] }));
    expect(again).toMatchObject({ ok: true, id: first.id, order_number: first.order_number, reused: true });
    // Something changed → a new order
    const changed = await db.shop.createOrder(order("r@example.com", { checkout_hash: "h2", reuse_ids: [first.id] }));
    expect(changed.ok && changed.id).not.toBe(first.id);
    // Not this browser's order → a new order
    const other = await db.shop.createOrder(order("r@example.com", { checkout_hash: "h1", reuse_ids: [] }));
    expect(other.ok && other.id).not.toBe(first.id);
  });

  it("never reuses an order that was paid or cancelled", async () => {
    const first = await db.shop.createOrder(order("q@example.com", { checkout_hash: "h" }));
    if (!first.ok) throw new Error(first.error);
    await confirmOrder(first.id, "pay_q");
    const again = await db.shop.createOrder(order("q@example.com", { checkout_hash: "h", reuse_ids: [first.id] }));
    expect(again.ok && again.id).not.toBe(first.id);
  });
});

describe("D-P3-1 checkout requests from other websites", () => {
  const body = () => ({
    items: [{ productId: product.id, quantity: 1 }],
    address: { full_name: "Anu Mathew", phone: "9846012345", line1: "House 1", city: "Pala", state: "Kerala", pincode: "686575", country: "IN" },
    email: "web@example.com",
    acceptedPolicies: true,
    confirmedAddress: true,
  });
  const post = (b: unknown, headers: Record<string, string>) =>
    createOrderPost(new Request("https://shop.example.com/api/checkout/create-order", { method: "POST", headers, body: JSON.stringify(b) }));

  it("refuses a form-style (text/plain) post and a post from another site", async () => {
    expect((await post(body(), { "content-type": "text/plain" })).status).toBe(403);
    expect((await post(body(), { "content-type": "application/json", origin: "https://evil.example", host: "shop.example.com" })).status).toBe(403);
    expect((await cartPost(new Request("https://shop.example.com/api/cart", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" }))).status).toBe(403);
    expect((await readStore()).orders).toHaveLength(0);
  });

  it("accepts the shop's own checkout, and the same checkout again gives the same order", async () => {
    const headers = { "content-type": "application/json", origin: "https://shop.example.com", host: "shop.example.com" };
    const r1 = await post(body(), headers);
    expect(r1.status).toBe(200);
    const o1 = (await r1.json()) as { orderId: string };
    // The browser now carries the signed orders cookie (set by the route into the jar)
    const r2 = await post(body(), headers);
    expect(((await r2.json()) as { orderId: string }).orderId).toBe(o1.orderId);
    const r3 = await post({ ...body(), customerNotes: "Please gift wrap" }, headers);
    expect(((await r3.json()) as { orderId: string }).orderId).not.toBe(o1.orderId);
    // Behind Coolify's proxy the original host arrives as X-Forwarded-Host
    const r4 = await post(body(), { "content-type": "application/json", origin: "https://shop.example.com", host: "10.0.0.5:3000", "x-forwarded-host": "shop.example.com" });
    expect(r4.status).toBe(200);
  });
});

describe("D-P2-4 admin sessions end when the password changes", () => {
  it("accepts a session only while the password is the one it was issued for", async () => {
    const hash = await hashPassword("first-password-123");
    const added = await db.admins.add({ email: "boss@example.com", full_name: "Boss", password_hash: hash, created_by: null });
    if (!added.ok) throw new Error(added.error);
    const token = await createSessionToken("boss@example.com", hash);
    expect((await verifySessionToken(token))?.v).toBe(await passwordFingerprint(hash));

    jar.set(ADMIN_COOKIE, token);
    expect(await getAdmin()).toEqual({ email: "boss@example.com" });

    const newHash = await hashPassword("second-password-456");
    await mutateStore((d) => void (d.admins.find((a) => a.email === "boss@example.com")!.password_hash = newHash));
    expect(await getAdmin()).toBeNull();

    // Signing in again with the new password works
    jar.set(ADMIN_COOKIE, await createSessionToken("boss@example.com", newHash));
    expect(await getAdmin()).toEqual({ email: "boss@example.com" });

    // Removing the admin still ends access too
    await mutateStore((d) => void (d.admins = d.admins.filter((a) => a.email !== "boss@example.com")));
    expect(await getAdmin()).toBeNull();
  });

  it("does not accept older sessions without a password fingerprint", async () => {
    const hash = await hashPassword("first-password-123");
    await db.admins.add({ email: "old@example.com", full_name: "Old", password_hash: hash, created_by: null });
    // An old-style token: same signature scheme, no "v"
    const secret = process.env.ADMIN_SESSION_SECRET!;
    const enc = new TextEncoder();
    const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64url");
    const bodyPart = b64(enc.encode(JSON.stringify({ email: "old@example.com", exp: Date.now() + 3_600_000 })));
    const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = b64(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(bodyPart))));
    jar.set(ADMIN_COOKIE, `${bodyPart}.${sig}`);
    expect(await verifySessionToken(`${bodyPart}.${sig}`)).not.toBeNull(); // genuine…
    expect(await getAdmin()).toBeNull(); // …but must sign in again
  });
});
