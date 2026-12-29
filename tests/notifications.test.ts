import { createHmac } from "node:crypto";
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";

/*
 * The whole path with the providers mocked: order → queue → message. Uses the real shop code on a throw-away
 * development store in a temporary folder (tests/setup.ts). Nothing leaves this computer.
 */
const smtpSend = vi.hoisted(() => vi.fn());
// Cashfree's records (the SDK is replaced; nothing is contacted)
type FakeCf = { order_id: string; order_status: string; order_amount: number; order_currency: string; order_tags: Record<string, string>; payments: object[] };
const cfOrders = vi.hoisted(() => new Map<string, FakeCf>());
vi.mock("cashfree-pg", () => {
  const notFound = () => Object.assign(new Error("404"), { response: { status: 404, data: { code: "order_not_found" } } });
  class Cashfree {
    async PGFetchOrder(id: string) {
      const o = cfOrders.get(id);
      if (!o) throw notFound();
      return { data: o };
    }
    async PGOrderFetchPayments(id: string) {
      return { data: cfOrders.get(id)?.payments ?? [] };
    }
  }
  return { Cashfree, CFEnvironment: { SANDBOX: "SANDBOX", PRODUCTION: "PRODUCTION" } };
});
vi.mock("nodemailer", () => ({ createTransport: () => ({ sendMail: smtpSend }) }));

import { db } from "@/lib/db";
import { mutateStore } from "@/lib/db/store";
import { confirmOrder } from "@/lib/payments";
import { notify, settleNotifications } from "@/lib/notifications";
import { CART_AFTER_MS, processQueue, recoverStale, remindCarts, sendTest, sweepOrders } from "@/lib/notifications/worker";
import { notifyStore } from "@/lib/notifications/store";
import { indianPhone } from "@/lib/notifications/phone";
import { param, wa } from "@/lib/notifications/templates/whatsapp";
import { restoreCart, saveCart } from "@/lib/notifications/carts";
import { cartKey } from "@/lib/customer/tokens";
import { POST as whatsappPost, GET as whatsappGet } from "@/app/api/webhooks/whatsapp/route";
import { POST as cashfreePost } from "@/app/api/webhooks/cashfree/route";
import type { Notification } from "@/lib/notifications/types";

type Mail = { to: string; subject: string; html: string; text: string; attachments?: { filename: string; content: string }[]; key: string };
type Wa = { to: string; template?: string; params: string[]; buttons: string[]; text?: string };
let mails: Mail[] = [];
let was: Wa[] = [];
let emailAnswer: () => Response | Promise<Response>;
let waAnswer: () => Response | Promise<Response>;
let waCount = 0;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const CUSTOMER = "anu@example.com";
const PHONE = "+919846012345";
const ADMIN = "shop@example.com";
const ADMIN_PHONE = "+918547572576";

function mockFetch() {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url === "https://api.resend.com/emails") {
      const r = await emailAnswer();
      if (r.ok) mails.push({ ...body, to: body.to[0], key: (init.headers as Record<string, string>)["Idempotency-Key"] });
      return r;
    }
    if (url.startsWith("https://graph.facebook.com/")) {
      const r = await waAnswer();
      if (r.ok) {
        const c = body.template?.components ?? [];
        was.push({
          to: body.to,
          template: body.template?.name,
          params: c.find((x: { type: string }) => x.type === "body")?.parameters.map((p: { text: string }) => p.text) ?? [],
          buttons: c.filter((x: { type: string }) => x.type === "button").map((b: { parameters: { payload: string }[] }) => b.parameters[0].payload),
          text: body.text?.body,
        });
      }
      return r;
    }
    throw new Error(`unexpected address ${url}`);
  });
}

const NOTIFY_FILE = ".data/notifications.json";
async function drain() {
  await settleNotifications();
  for (let i = 0; i < 30; i++) {
    await processQueue();
    await new Promise((r) => setTimeout(r, 5));
    const rows = (await notifyStore.list({ pageSize: 500 })).rows;
    if (!rows.some((r) => r.status === "sending" || (r.status === "queued" && r.not_before <= new Date().toISOString()))) return;
  }
}
/** As if the waiting time had passed. */
function skipWait() {
  const d = JSON.parse(fs.readFileSync(NOTIFY_FILE, "utf8"));
  for (const r of d.rows) if (r.status === "queued") r.not_before = new Date(0).toISOString();
  fs.writeFileSync(NOTIFY_FILE, JSON.stringify(d));
}
function editRows(fn: (d: { rows: Notification[]; carts: { updated_at: string }[] }) => void) {
  const d = JSON.parse(fs.readFileSync(NOTIFY_FILE, "utf8"));
  fn(d);
  fs.writeFileSync(NOTIFY_FILE, JSON.stringify(d));
}
const rowsOf = (id: string) => notifyStore.forOrder(id);

let email = 0;
async function makeOrder(o: { consent?: boolean; email?: string; phone?: string; cartId?: string | null; customerId?: string | null } = {}) {
  const { products } = await db.shop.products({ categorySlug: "saree", limit: 50 });
  const p = products.find((x) => !x.variants.length && !x.colours?.length && x.stock_qty > 4)!;
  const phone = o.phone ?? PHONE;
  const r = await db.shop.createOrder({
    customer_id: o.customerId ?? null,
    email: o.email ?? CUSTOMER,
    phone,
    full_name: "Anu <b>Mathew</b>",
    shipping_address: { full_name: "Anu <b>Mathew</b>", phone, line1: "House 1", line2: null, city: "Pala", state: "Kerala", pincode: "686575", country: "IN" },
    items: [
      {
        product_id: p.id, product_name: p.name, product_type: p.product_type, image_url: null, unit_price: 129900, quantity: 2, length_metres: null, size: null,
        colour: null, stitching: false, stitching_charge: 0, sizing: null, dispatch_type: "in_stock", line_total: 259800,
      },
    ],
    subtotal: 259800, stitching_total: 0, shipping_fee: 12000, discount: 0, coupon_code: null, total: 271800, is_international: false, customer_notes: null,
    whatsapp_consent: o.consent ?? true,
    cart_id: o.cartId ?? null,
  });
  if (!r.ok) throw new Error(r.error);
  return { id: r.id, number: r.order_number, product: p };
}
const paid = async (o: Parameters<typeof makeOrder>[0] = {}) => {
  const x = await makeOrder(o);
  await confirmOrder(x.id, `pay_${x.id.slice(0, 8)}`);
  await drain();
  return x;
};
const cod = async (o: Parameters<typeof makeOrder>[0] = {}) => {
  const x = await makeOrder(o);
  await confirmOrder(x.id, "cod", { fee: 4000 });
  await drain();
  return x;
};
async function change(id: string, patch: Parameters<typeof db.orders.update>[1]) {
  await db.orders.update(id, patch);
  notify.order(id);
  await drain();
}
const reset = () => {
  mails = [];
  was = [];
};

beforeEach(async () => {
  reset();
  waCount = 0;
  emailAnswer = () => json({ id: "re_1" });
  waAnswer = () => json({ messages: [{ id: `wamid.${++waCount}.${Math.random()}` }] });
  mockFetch();
  smtpSend.mockReset();
  Object.assign(process.env, {
    EMAIL_ENABLED: "true", EMAIL_PROVIDER: "resend", RESEND_API_KEY: "re_test", EMAIL_FROM: "Amaris <orders@example.com>",
    WHATSAPP_ENABLED: "true", WHATSAPP_TOKEN: "t", WHATSAPP_PHONE_NUMBER_ID: "555", WHATSAPP_APP_SECRET: "appsecret", WHATSAPP_VERIFY_TOKEN: "verify-me",
    CASHFREE_APP_ID: "TEST_app", CASHFREE_SECRET_KEY: "hook", CASHFREE_ENV: "sandbox",
  });
  fs.rmSync(NOTIFY_FILE, { force: true });
  await db.settings.save({ ...(await db.settings.get()), admin_email: ADMIN, admin_whatsapp: ADMIN_PHONE, low_stock_threshold: 1 });
  await mutateStore((d) => {
    d.products.forEach((p) => p.status === "published" && (p.stock_qty = Math.max(p.stock_qty, 50)));
    d.orders = [];
    d.order_items = [];
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await settleNotifications();
  vi.restoreAllMocks();
});

const only = <T,>(a: T[]) => {
  expect(a).toHaveLength(1);
  return a[0];
};
const toCustomer = () => mails.filter((m) => m.to === CUSTOMER);
const toAdmin = () => mails.filter((m) => m.to === ADMIN);
const waCustomer = () => was.filter((w) => w.to === PHONE.slice(1));
const waAdmin = () => was.filter((w) => w.to === ADMIN_PHONE.slice(1));

describe("phone numbers", () => {
  it("formats Indian numbers and refuses others", () => {
    for (const s of ["9846012345", "09846012345", "919846012345", "+91 98460-12345", "00919846012345", " 98460 12345 "]) expect(indianPhone(s)).toBe(PHONE);
    for (const s of ["", null, "12345", "5846012345", "+14155552671", "98460123456", "+9198460", "abc"]) expect(indianPhone(s)).toBeNull();
  });
});

describe("each event goes to the right people", () => {
  it("paid order: email with invoice PDF, WhatsApp, and both admin alerts", async () => {
    const o = await paid();
    const m = only(toCustomer());
    expect(m.subject).toContain(o.number);
    for (const part of [m.html, m.text]) for (const s of [o.number, "2,718", "Pala", "686575", "+91 8547572576"]) expect(part).toContain(s);
    expect(m.html).not.toContain("<b>Mathew");
    expect(m.html).toContain("logo-dark");
    const pdf = only(m.attachments!);
    expect(pdf.filename).toBe(`Amaris-invoice-${o.number}.pdf`);
    const doc = await PDFDocument.load(Buffer.from(pdf.content, "base64"));
    expect(doc.getTitle()).toBe(`Invoice ${o.number}`);
    expect(only(toAdmin()).subject).toBe(`New order ${o.number}`);
    const w = only(waCustomer());
    expect(w.template).toBe("amaris_order_confirmed");
    expect(w.params.slice(0, 3)).toEqual(["Anu", o.number, "₹2,718"]);
    expect(only(waAdmin()).template).toBe("amaris_admin_new_order");
    expect(await rowsOf(o.id)).toHaveLength(4);
  });

  it("cash on delivery: no PDF, WhatsApp asks for YES / NO", async () => {
    const o = await cod();
    const m = only(toCustomer());
    expect(m.attachments).toBeUndefined();
    expect(m.text).toContain("To pay on delivery: ₹2,758");
    const w = only(waCustomer());
    expect(w.template).toBe("amaris_cod_confirm");
    expect(w.buttons).toEqual([`COD_YES:${o.id}`, `COD_NO:${o.id}`]);
    expect(only(toAdmin()).subject).toContain("cash on delivery");
    expect(only(waAdmin()).params).toContain("Cash on delivery");
    expect((await db.orders.get(o.id))!.cod_confirmation).toBe("pending");
  });

  it("shipped, out for delivery, delivered", async () => {
    const o = await paid();
    reset();
    await change(o.id, { status: "dispatched", carrier: "India Post", consignment_number: "EL123456789IN" });
    expect(only(toCustomer()).text).toContain("EL123456789IN");
    expect(only(waCustomer()).params).toContain("EL123456789IN");
    expect([...toAdmin(), ...waAdmin()]).toHaveLength(0);
    reset();
    await change(o.id, { out_for_delivery_at: new Date().toISOString() });
    expect(mails).toHaveLength(0);
    expect(only(waCustomer()).template).toBe("amaris_out_for_delivery");
    reset();
    await change(o.id, { status: "delivered" });
    expect(only(toCustomer()).text).toContain(`/product/${o.product.slug}#reviews`);
    expect(only(waCustomer()).template).toBe("amaris_order_delivered");
    expect(only(waCustomer()).params[2]).toContain("#reviews");
  });

  it("cancelled and refunded: customer email + WhatsApp, admin email only", async () => {
    for (const status of ["cancelled", "refunded"] as const) {
      const o = await paid();
      reset();
      await change(o.id, { status });
      expect(only(toCustomer()).text).toContain(o.number);
      expect(only(waCustomer()).template).toBe(`amaris_order_${status}`);
      expect(only(toAdmin()).subject).toContain(status);
      expect(waAdmin()).toHaveLength(0);
    }
  });

  it("an unpaid order that is closed tells nobody", async () => {
    const o = await makeOrder();
    await change(o.id, { status: "cancelled" });
    expect([...mails, ...was]).toHaveLength(0);
  });

  it("sign-up and password reset: email only, links are not stored", async () => {
    const r = await db.accounts.create({ email: `new${++email}@example.com`, full_name: "Nila", phone: PHONE, password_hash: "x:y" });
    if (!r.ok) throw new Error(r.error);
    notify.signup(r.id, `new${email}@example.com`);
    notify.passwordReset(r.id, `new${email}@example.com`);
    await drain();
    expect(mails.map((m) => m.subject).sort()).toEqual(["Set a new password", "Welcome to Amaris Boutique"]);
    expect(mails.find((m) => m.subject.startsWith("Welcome"))!.text).toContain("/account/verify?token=");
    expect(mails.find((m) => m.subject.startsWith("Set"))!.text).toContain("/reset-password?token=");
    expect(was).toHaveLength(0);
    expect(fs.readFileSync(NOTIFY_FILE, "utf8")).not.toContain("token=");
  });

  it("low stock: one admin email when a sale crosses the threshold", async () => {
    const o = await makeOrder();
    await mutateStore((d) => void (d.products.find((p) => p.id === o.product.id)!.stock_qty = 3));
    await confirmOrder(o.id, "pay_low");
    await drain();
    const low = toAdmin().filter((m) => m.subject === "Low stock");
    expect(only(low).text).toContain(`${o.product.name}: 1 left`);
    reset();
    await paid();
    expect(toAdmin().filter((m) => m.subject === "Low stock")).toHaveLength(0);
  });

  it("low stock by a correction in the dashboard", async () => {
    const { products } = await db.shop.products({ categorySlug: "saree", limit: 1 });
    const r = await db.inventory.adjust({ productId: products[0].id, variantId: null, mode: "set", amount: 1, reason: "correction", note: null }, null);
    if (!r.ok) throw new Error(r.error);
    notify.stock(r.movement);
    notify.stock(r.movement);
    await drain();
    expect(only(toAdmin()).subject).toBe("Low stock");
  });
});

describe("consent and settings", () => {
  it("no WhatsApp without consent; the log says why", async () => {
    const o = await paid({ consent: false });
    expect(waCustomer()).toHaveLength(0);
    expect(waAdmin()).toHaveLength(1);
    const row = (await rowsOf(o.id)).find((r) => r.channel === "whatsapp" && r.audience === "customer")!;
    expect(row.status).toBe("skipped");
    expect(row.error).toContain("didn't agree");
  });
  it("no WhatsApp to a foreign number", async () => {
    await paid({ phone: "+14155552671" });
    expect(was.map((w) => w.to)).toEqual([ADMIN_PHONE.slice(1)]);
  });
  it("EMAIL_ENABLED / WHATSAPP_ENABLED switch a channel off", async () => {
    process.env.EMAIL_ENABLED = "false";
    await paid();
    expect(mails).toHaveLength(0);
    expect(was).toHaveLength(2);
    reset();
    process.env.EMAIL_ENABLED = "true";
    process.env.WHATSAPP_ENABLED = "false";
    const o = await paid();
    expect(mails).toHaveLength(2);
    expect(was).toHaveLength(0);
    // Switching it on later doesn't send old messages
    process.env.WHATSAPP_ENABLED = "true";
    notify.order(o.id);
    await drain();
    expect(was).toHaveLength(0);
  });
  it("no admin number set: no admin WhatsApp", async () => {
    await db.settings.save({ ...(await db.settings.get()), admin_whatsapp: null });
    await paid();
    expect(waAdmin()).toHaveLength(0);
  });
  it("SMTP is used when chosen", async () => {
    process.env.EMAIL_PROVIDER = "smtp";
    process.env.SMTP_HOST = "smtp.example.com";
    smtpSend.mockResolvedValue({ messageId: "<1>" });
    await paid();
    expect(mails).toHaveLength(0);
    expect(smtpSend.mock.calls.map((c) => c[0].to).sort()).toEqual([CUSTOMER, ADMIN]);
    delete process.env.SMTP_HOST;
  });
});

describe("failures never touch the order", () => {
  it("both providers down: the order is confirmed at once, 4 tries, then failed", async () => {
    emailAnswer = () => json({ message: "down" }, 503);
    waAnswer = () => json({ error: { code: 131000, message: "down" } }, 500);
    const o = await makeOrder();
    expect((await confirmOrder(o.id, "pay_x")).status).toBe("paid");
    for (let i = 0; i < 6; i++) {
      await drain();
      skipWait();
    }
    expect((await db.orders.get(o.id))!.status).toBe("paid");
    for (const r of await rowsOf(o.id)) {
      expect(r.status).toBe("failed");
      expect(r.attempts).toBe(4);
      expect(r.error).toContain("down");
    }
  });
  it("a provider that hangs doesn't hold up the order", async () => {
    const waiting: (() => void)[] = [];
    emailAnswer = () => new Promise<Response>((ok) => void waiting.push(() => ok(json({ id: "x" }))));
    const o = await makeOrder();
    const t = Date.now();
    expect((await confirmOrder(o.id, "pay_slow")).status).toBe("paid");
    expect(Date.now() - t).toBeLessThan(1000);
    await settleNotifications();
    const stop = setInterval(() => waiting.splice(0).forEach((go) => go()), 5);
    await new Promise((r) => setTimeout(r, 200));
    await drain();
    clearInterval(stop);
  });
  it("the message store failing doesn't break the order, and the sweep sends it later, once", async () => {
    const add = vi.spyOn(notifyStore, "add").mockRejectedValue(new Error("no database"));
    const o = await makeOrder();
    expect((await confirmOrder(o.id, "pay_y")).status).toBe("paid");
    await drain();
    expect(mails).toHaveLength(0);
    add.mockRestore();
    await sweepOrders();
    await sweepOrders();
    await drain();
    expect(toCustomer()).toHaveLength(1);
    expect(toAdmin()).toHaveLength(1);
  });
  it("recovers: fails once, then sends once, with the same idempotency key", async () => {
    let n = 0;
    const keys: string[] = [];
    emailAnswer = () => (++n <= 2 ? json({ message: "busy" }, 429) : json({ id: "ok" }));
    const o = await paid();
    expect(mails).toHaveLength(0);
    skipWait();
    await drain();
    expect(toCustomer()).toHaveLength(1);
    keys.push(...mails.map((m) => m.key));
    expect(new Set(keys).size).toBe(2);
    expect((await rowsOf(o.id)).every((r) => r.status === "sent")).toBe(true);
  });
  it("a wrong address or unapproved template is not tried again", async () => {
    emailAnswer = () => json({ message: "invalid to" }, 422);
    waAnswer = () => json({ error: { code: 132001, message: "template does not exist" } }, 400);
    const o = await paid();
    for (const r of await rowsOf(o.id)) expect([r.status, r.attempts]).toEqual(["failed", 1]);
  });
  it("a WhatsApp timeout is not repeated (it may have arrived)", async () => {
    waAnswer = () => {
      throw new DOMException("timed out", "TimeoutError");
    };
    const o = await paid();
    for (const r of (await rowsOf(o.id)).filter((x) => x.channel === "whatsapp")) {
      expect(r.status).toBe("failed");
      expect(r.error).toContain("may have been sent");
    }
  });
  it("interrupted by a restart: email is tried again, WhatsApp is left to the shop", async () => {
    const o = await paid();
    editRows((d) => d.rows.forEach((r) => Object.assign(r, { status: "sending", locked_until: new Date(0).toISOString() })));
    await recoverStale();
    const rows = await rowsOf(o.id);
    expect(rows.filter((r) => r.channel === "email").every((r) => r.status === "queued")).toBe(true);
    expect(rows.filter((r) => r.channel === "whatsapp").every((r) => r.status === "failed")).toBe(true);
  });
  it("send again works for a failed message", async () => {
    emailAnswer = () => json({ message: "bad" }, 422);
    const o = await paid();
    emailAnswer = () => json({ id: "ok" });
    const failed = (await rowsOf(o.id)).find((r) => r.audience === "customer" && r.channel === "email")!;
    expect(await notifyStore.requeue(failed.id)).toBe(true);
    await drain();
    expect(toCustomer()).toHaveLength(1);
    expect(await notifyStore.requeue(failed.id)).toBe(false);
  });
});

describe("no duplicates", () => {
  it("the same payment reported many times, in parallel", async () => {
    const o = await makeOrder();
    await Promise.all([...Array(8)].map(() => confirmOrder(o.id, "pay_same")));
    for (let i = 0; i < 5; i++) notify.order(o.id);
    await sweepOrders();
    await drain();
    expect([mails.length, was.length]).toEqual([2, 2]);
  });
  it("parallel senders don't send a message twice", async () => {
    const o = await makeOrder();
    await confirmOrder(o.id, "pay_par");
    await settleNotifications();
    const batches = await Promise.all([notifyStore.claim(10), notifyStore.claim(10), notifyStore.claim(10)]);
    const ids = batches.flat().map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("saving the same consignment number again sends nothing; a corrected one sends the new number once", async () => {
    const o = await paid();
    await change(o.id, { status: "dispatched", consignment_number: "EL1" });
    reset();
    await change(o.id, { status: "dispatched", consignment_number: "EL1" });
    expect(mails).toHaveLength(0);
    await change(o.id, { status: "dispatched", consignment_number: "EL2" });
    expect(only(toCustomer()).text).toContain("EL2");
  });
});

const cashfree = (type: string, cfOrderId: string, secret = "hook") => {
  const body = JSON.stringify({ type, data: { order: { order_id: cfOrderId } } });
  const ts = String(Math.floor(Date.now() / 1000));
  return cashfreePost(new Request("http://x/api", { method: "POST", body, headers: { "x-webhook-timestamp": ts, "x-webhook-signature": createHmac("sha256", secret).update(ts + body).digest("base64") } }));
};
/** The order's Cashfree attempt (ACTIVE), as if the customer had opened the payment. */
const attach = async (orderId: string, totalPaise: number) => {
  const c = (await db.shop.claimGatewayOrder(orderId, null))!;
  cfOrders.set(c.cfOrderId, { order_id: c.cfOrderId, order_status: "ACTIVE", order_amount: totalPaise / 100, order_currency: "INR", order_tags: { shop_order: orderId }, payments: [] });
  return c.cfOrderId;
};
const cfPaid = (cfOrderId: string, rupees: number) => {
  const o = cfOrders.get(cfOrderId)!;
  Object.assign(o, { order_status: "PAID", order_amount: rupees });
  o.payments.push({ cf_payment_id: 5000000001, payment_status: "SUCCESS", payment_amount: rupees, payment_currency: "INR" });
};

describe("failed payments", () => {
  it("retry link once, after a wait, only if still unpaid", async () => {
    const o = await makeOrder();
    const cf = await attach(o.id, 271800);
    await cashfree("PAYMENT_FAILED_WEBHOOK", cf);
    await cashfree("PAYMENT_USER_DROPPED_WEBHOOK", cf);
    await drain();
    expect([...mails, ...was]).toHaveLength(0);
    skipWait();
    await drain();
    const link = `/checkout/pay/${o.id}?key=`;
    expect(only(toCustomer()).text).toContain(link);
    expect(only(waCustomer()).params[3]).toContain(link);
    expect(toAdmin()).toHaveLength(0);
  });
  it("paid on the second try: no retry link", async () => {
    const o = await makeOrder();
    const cf = await attach(o.id, 271800);
    await cashfree("PAYMENT_FAILED_WEBHOOK", cf);
    cfPaid(cf, 2718);
    await cashfree("PAYMENT_SUCCESS_WEBHOOK", cf);
    await drain();
    skipWait();
    await drain();
    expect(only(toCustomer()).subject).toContain("Order confirmed");
  });
  it("a made-up webhook is refused", async () => {
    expect((await cashfree("PAYMENT_FAILED_WEBHOOK", "AMR1_x", "wrong")).status).toBe(400);
  });
  it("a payment of the wrong amount alerts the shop once", async () => {
    const o = await makeOrder();
    const cf = await attach(o.id, 271800);
    cfPaid(cf, 1); // Cashfree says paid, but ₹1 instead of ₹2,718
    for (let i = 0; i < 3; i++) await cashfree("PAYMENT_SUCCESS_WEBHOOK", cf);
    await drain();
    expect(only(toAdmin()).subject).toContain("Check a payment");
    expect(toCustomer()).toHaveLength(0);
  });
});

const hook = (value: object, o: { secret?: string; phoneId?: string } = {}) => {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: o.phoneId ?? "555" }, ...value } }] }] });
  return whatsappPost(new Request("http://x/api", { method: "POST", body, headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", o.secret ?? "appsecret").update(body).digest("hex")}` } }));
};
let mid = 0;
const button = (payload: string, from = PHONE) => hook({ messages: [{ id: `in.${++mid}`, from: from.slice(1), type: "button", button: { payload, text: payload.slice(4, 7) } }] });
const say = (body: string, extra: object = {}, from = PHONE) => hook({ messages: [{ id: `in.${++mid}`, from: from.slice(1), type: "text", text: { body }, ...extra }] });

describe("WhatsApp replies", () => {
  it("only signed webhooks, only the right token", async () => {
    expect((await hook({}, { secret: "wrong" })).status).toBe(401);
    expect((await whatsappPost(new Request("http://x", { method: "POST", body: "{}" }))).status).toBe(401);
    const get = (t: string) => whatsappGet(new Request(`http://x/?hub.mode=subscribe&hub.verify_token=${t}&hub.challenge=42`));
    expect((await get("nope")).status).toBe(403);
    expect(await (await get("verify-me")).text()).toBe("42");
    delete process.env.WHATSAPP_APP_SECRET;
    expect((await hook({}, { secret: "" })).status).toBe(401);
  });
  it("YES button confirms, thanks once, and repeats change nothing", async () => {
    const o = await cod();
    reset();
    await button(`COD_YES:${o.id}`);
    await button(`COD_YES:${o.id}`);
    await drain();
    const order = (await db.orders.get(o.id))!;
    expect([order.status, order.cod_confirmation]).toEqual(["paid", "confirmed"]);
    expect(only(waCustomer()).text).toContain("confirmed");
    expect(mails).toHaveLength(0);
  });
  it("NO cancels, puts stock back once and tells both sides", async () => {
    const o = await cod();
    const stock = async () => (await db.products.get(o.product.id))!.stock_qty;
    const before = await stock();
    reset();
    await say("no");
    await button(`COD_NO:${o.id}`);
    await drain();
    const order = (await db.orders.get(o.id))!;
    expect([order.status, order.cod_confirmation]).toEqual(["cancelled", "cancelled"]);
    expect(await stock()).toBe(before + 2);
    expect(only(toCustomer()).subject).toContain("cancelled");
    expect(only(waCustomer()).template).toBe("amaris_order_cancelled");
    expect(only(toAdmin()).subject).toContain("cancelled");
  });
  it("NO after packing started changes nothing but alerts the shop", async () => {
    const o = await cod();
    await change(o.id, { status: "processing" });
    reset();
    await button(`COD_NO:${o.id}`);
    await drain();
    const order = (await db.orders.get(o.id))!;
    expect([order.status, order.cod_confirmation]).toEqual(["processing", "cancelled"]);
    expect(only(toAdmin()).subject).toContain("replied NO");
  });
  it("YES then NO: stays confirmed, shop is told once", async () => {
    const o = await cod();
    await button(`COD_YES:${o.id}`);
    await drain();
    reset();
    await button(`COD_NO:${o.id}`);
    await button(`COD_NO:${o.id}`);
    await drain();
    expect((await db.orders.get(o.id))!.status).toBe("paid");
    expect(only(toAdmin()).subject).toContain("replied NO");
  });
  it("another phone can't answer for the order", async () => {
    const o = await cod();
    reset();
    await button(`COD_NO:${o.id}`, "+919999999999");
    await drain();
    expect((await db.orders.get(o.id))!.cod_confirmation).toBe("pending");
  });
  it("typed YES with two waiting orders: only the one replied to", async () => {
    const a = await cod();
    const b = await cod({ email: "two@example.com" });
    await say("YES");
    await drain();
    expect((await db.orders.get(a.id))!.cod_confirmation).toBe("pending");
    expect((await db.orders.get(b.id))!.cod_confirmation).toBe("pending");
    const sent = (await rowsOf(b.id)).find((r) => r.channel === "whatsapp" && r.audience === "customer")!;
    await say("Yes", { context: { id: sent.provider_id } });
    await drain();
    expect((await db.orders.get(a.id))!.cod_confirmation).toBe("pending");
    expect((await db.orders.get(b.id))!.cod_confirmation).toBe("confirmed");
  });
  it("other messages are passed on to the shop, not acted on", async () => {
    const o = await cod();
    reset();
    await say("No, please change the colour");
    await drain();
    expect((await db.orders.get(o.id))!.cod_confirmation).toBe("pending");
    expect(only(toAdmin()).text).toContain("change the colour");
  });
  it("STOP ends WhatsApp messages, START brings them back", async () => {
    await say("STOP");
    await paid();
    expect(waCustomer()).toHaveLength(0);
    await say("start");
    await paid({ email: "again@example.com" });
    expect(waCustomer()).toHaveLength(1);
  });
  it("delivery reports update the log and never go backwards", async () => {
    const o = await paid();
    const row = async () => (await rowsOf(o.id)).find((r) => r.channel === "whatsapp" && r.audience === "customer")!;
    const id = (await row()).provider_id!;
    await hook({ statuses: [{ id, status: "read" }] });
    await hook({ statuses: [{ id, status: "delivered" }] });
    expect((await row()).status).toBe("read");
    const admin = (await rowsOf(o.id)).find((r) => r.channel === "whatsapp" && r.audience === "admin")!;
    await hook({ statuses: [{ id: admin.provider_id, status: "failed", errors: [{ code: 131026, title: "Not on WhatsApp" }] }] });
    const after = (await notifyStore.get(admin.id))!;
    expect([after.status, after.error]).toEqual(["failed", "WhatsApp 131026: Not on WhatsApp"]);
  });
  it("another number's webhook is ignored", async () => {
    const o = await cod();
    await hook({ messages: [{ id: "z", from: PHONE.slice(1), type: "text", text: { body: "NO" } }] }, { phoneId: "999" });
    expect((await db.orders.get(o.id))!.cod_confirmation).toBe("pending");
  });
});

describe("cart reminders", () => {
  const line = async () => {
    const { products } = await db.shop.products({ categorySlug: "saree", limit: 1 });
    return { productId: products[0].id, quantity: 1 };
  };
  const age = () => editRows((d) => d.carts.forEach((c) => (c.updated_at = new Date(Date.now() - CART_AFTER_MS - 1000).toISOString())));
  const guest = async (extra: object = {}) => (await saveCart(undefined, { items: [await line()], email: CUSTOMER, ...extra }, null))!;

  it("nothing is kept for an unknown visitor", async () => {
    expect(await saveCart(undefined, { items: [await line()] }, null)).toBeNull();
  });
  it("guest: one reminder after an hour, email only without WhatsApp consent", async () => {
    await guest({ phone: "9846012345" });
    await remindCarts();
    await drain();
    expect(mails).toHaveLength(0);
    age();
    await remindCarts();
    await remindCarts();
    await drain();
    const m = only(toCustomer());
    expect(m.text).toContain("/cart?restore=");
    expect(m.text).toContain("/reminders?a=");
    expect(was).toHaveLength(0);
    age();
    await remindCarts();
    await drain();
    expect(mails).toHaveLength(1);
  });
  it("with consent: email and WhatsApp", async () => {
    await guest({ phone: "9846012345", whatsappConsent: true });
    age();
    await remindCarts();
    await drain();
    expect(mails).toHaveLength(1);
    expect(only(was).template).toBe("amaris_cart_reminder");
  });
  it("stops when the order is completed, before or after it is queued", async () => {
    const id = await guest();
    await paid({ cartId: id });
    reset();
    age();
    await remindCarts();
    await drain();
    expect(mails).toHaveLength(0);

    const id2 = await guest();
    age();
    await remindCarts(); // queued…
    await paid({ cartId: id2, email: "other@example.com" }); // …ordered with another email before it is sent
    skipWait();
    await drain();
    expect(mails.filter((m) => m.text.includes("restore="))).toHaveLength(0);
  });
  it("a new cart within a week gets no second reminder", async () => {
    await guest();
    age();
    await remindCarts();
    await drain();
    await guest();
    age();
    await remindCarts();
    await drain();
    expect(mails).toHaveLength(1);
  });
  it("emptied carts and people who opted out get none", async () => {
    const id = await guest();
    await saveCart(id, { items: [] }, null);
    age();
    await remindCarts();
    await notifyStore.optOut("off@example.com");
    await guest({ email: "off@example.com" });
    age();
    await remindCarts();
    await drain();
    expect(mails).toHaveLength(0);
  });
  it("an update without contact keeps the contact; another account can't take the cart over", async () => {
    const id = await guest();
    expect(await saveCart(id, { items: [await line()] }, null)).toBe(id);
    expect((await notifyStore.getCart(id))!.email).toBe(CUSTOMER);
    const user = { id: "u1", email: "u1@example.com", full_name: "U", phone: "", email_verified_at: null };
    const mine = (await saveCart(undefined, { items: [await line()] }, user))!;
    expect(await saveCart(mine, { items: [await line()], email: "thief@example.com" }, null)).not.toBe(mine);
  });
  it("the link restores the items with today's price, and only with its key", async () => {
    const id = await guest();
    const items = await restoreCart(`${id}.${cartKey(id)}`);
    expect(items[0].unitPrice).toBeGreaterThan(0);
    expect(await restoreCart(`${id}.${"a".repeat(32)}`)).toEqual([]);
  });
});

describe("test button and templates", () => {
  it("sends a test and reports problems", async () => {
    expect(await sendTest("email", ADMIN)).toEqual({ ok: true });
    expect(await sendTest("whatsapp", ADMIN_PHONE)).toEqual({ ok: true });
    emailAnswer = () => json({ message: "domain is not verified" }, 403);
    expect((await sendTest("email", ADMIN)).error).toContain("not verified");
    process.env.WHATSAPP_ENABLED = "false";
    expect((await sendTest("whatsapp", ADMIN_PHONE)).error).toContain("switched off");
  });
  it("template variables are single lines and never empty", () => {
    expect(param(" a\n\tb    c ")).toBe("a b c");
    expect(param("")).toBe("-");
  });
  it("the code and docs/WHATSAPP_TEMPLATES.md agree on names and variables", async () => {
    const doc = fs.readFileSync(process.env.PROJECT_ROOT + "/docs/WHATSAPP_TEMPLATES.md", "utf8").replace(/\r\n/g, "\n"); // Windows checkouts
    const o = { ...(await db.orders.get((await makeOrder()).id))!, consignment_number: "EL1" };
    const all = [
      wa.orderPaid(o, "l"), wa.codConfirm(o), wa.paymentFailed(o, "l"), wa.shipped(o, "l"), wa.outForDelivery(o), wa.delivered(o, "l"), wa.cancelled(o, "n"),
      wa.refunded(o, "n"), wa.cart("a", "b", "l"), wa.adminOrder("1", "2", "3", "4", "5"),
    ];
    for (const t of all) {
      if (t.kind !== "template") throw new Error("text");
      const section = doc.split(/^## /m).find((s) => s.startsWith(`${t.template}\n`));
      expect(section, t.template).toBeTruthy();
      const text = section!.match(/```\n([\s\S]*?)\n```/)![1];
      const vars = new Set(text.match(/\{\{\d+\}\}/g));
      expect(vars.size, t.template).toBe(t.params.length);
      expect(text.startsWith("{{") || /\}\}\W?$/.test(text), `${t.template} starts or ends with a variable`).toBe(false);
    }
  });
});
