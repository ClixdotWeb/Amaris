import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * M-7: error monitoring (Sentry) only when SENTRY_DSN is set, with personal and payment data removed.
 * The Sentry SDK is replaced by a recorder: nothing is sent anywhere.
 */
const sent = vi.hoisted(() => ({ events: [] as { kind: string; value: unknown; ctx: Record<string, unknown> }[] }));
vi.mock("@sentry/nextjs", () => ({
  captureMessage: (value: string, ctx: Record<string, unknown>) => sent.events.push({ kind: "message", value, ctx }),
  captureException: (value: unknown, ctx: Record<string, unknown>) => sent.events.push({ kind: "exception", value, ctx }),
}));

import { createHmac } from "node:crypto";
import { report, scrubText, scrubEvent, flushReports } from "@/lib/monitoring";
import { db } from "@/lib/db";
import { mutateStore } from "@/lib/db/store";
import { POST as razorpayPost } from "@/app/api/webhooks/razorpay/route";
import { notify, settleNotifications } from "@/lib/notifications";
import { processQueue } from "@/lib/notifications/worker";
import { notifyStore } from "@/lib/notifications/store";

const DSN = "https://publickey@o1.ingest.sentry.io/1";
const all = () => JSON.stringify(sent.events);

beforeEach(() => {
  sent.events.length = 0;
  delete process.env.SENTRY_DSN;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await settleNotifications();
  await flushReports();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("M-7 scrubbing", () => {
  it("removes emails, phone numbers, UPI ids, card-like numbers, payment ids and order keys from text", () => {
    const t = scrubText("anu@example.com paid by anu.m@okbank, phone +91 98460 12345 / 9846012345, card 4111 1111 1111 1111, pay_ABC123xyz order_DEF456 https://x.in/order/success/1?key=secretkey123");
    for (const bad of ["anu@example.com", "anu.m@okbank", "98460", "9846012345", "4111", "pay_ABC123xyz", "order_DEF456", "secretkey123"]) expect(t).not.toContain(bad);
  });

  it("drops cookies, headers, request bodies, the user and sensitive keys from events", () => {
    const e = scrubEvent({
      message: "Failed for anu@example.com",
      user: { email: "anu@example.com", ip_address: "1.2.3.4" },
      request: { url: "https://shop/x?key=abc", cookies: { amaris_customer: "t" }, headers: { cookie: "a=b", "user-agent": "UA" }, data: { password: "p" }, query_string: "key=abc" },
      extra: { password: "hunter2", address: { line1: "House 1" }, phone: "9846012345", order: "AMR1001", note: "call 9846012345" },
      breadcrumbs: [{ message: "sent to anu@example.com", data: { url: "https://shop/pay?key=k1", email: "anu@example.com" } }],
      exception: { values: [{ type: "Error", value: "SMTP 550 anu@example.com unknown" }] },
    });
    const s = JSON.stringify(e);
    for (const bad of ["anu@example.com", "1.2.3.4", "amaris_customer", "a=b", "hunter2", "House 1", "9846012345", "key=abc", "k1"]) expect(s).not.toContain(bad);
    expect(e.extra?.order).toBe("AMR1001"); // order numbers are fine to keep
    expect(e.user).toBeUndefined();
  });
});

describe("M-7 reporting", () => {
  it("sends nothing when SENTRY_DSN is not set", async () => {
    await report("error", "Something broke", { order: "AMR1001" });
    expect(sent.events).toHaveLength(0);
  });

  it("reports a webhook with a bad signature", async () => {
    process.env.SENTRY_DSN = DSN;
    process.env.RAZORPAY_WEBHOOK_SECRET = "hook";
    const res = await razorpayPost(new Request("https://shop/api/webhooks/razorpay", { method: "POST", headers: { "x-razorpay-signature": "wrong" }, body: "{}" }));
    expect(res.status).toBe(400);
    await flushReports();
    expect(all()).toMatch(/Razorpay webhook with a bad signature/);
  });

  it("reports a failed payment by order number only (no email, phone or payment id)", async () => {
    process.env.SENTRY_DSN = DSN;
    process.env.RAZORPAY_WEBHOOK_SECRET = "hook";
    const { products } = await db.shop.products({ limit: 50 });
    const p = products.find((x) => !x.variants.length && !x.colours?.length && !x.sizes.length && x.product_type === "ready_made")!;
    await mutateStore((d) => void (d.products.find((x) => x.id === p.id)!.stock_qty = 50));
    const o = await db.shop.createOrder({
      customer_id: null, email: "failed.payer@example.com", phone: "+919846012345", full_name: "Failed Payer",
      shipping_address: { full_name: "Failed Payer", phone: "+919846012345", line1: "House 1", line2: null, city: "Pala", state: "Kerala", pincode: "686575", country: "IN" },
      items: [{ product_id: p.id, product_name: p.name, product_type: "ready_made", image_url: null, unit_price: 100000, quantity: 1, length_metres: null, size: null, colour: null, stitching: false, stitching_charge: 0, sizing: null, dispatch_type: "in_stock", line_total: 100000 }],
      subtotal: 100000, stitching_total: 0, shipping_fee: 0, discount: 0, coupon_code: null, total: 100000, is_international: false, customer_notes: null, whatsapp_consent: false, cart_id: null,
    });
    if (!o.ok) throw new Error(o.error);
    await db.shop.setRazorpayOrder(o.id, "order_RZPFAIL1");
    const body = JSON.stringify({ event: "payment.failed", payload: { payment: { entity: { id: "pay_FAILED1", order_id: "order_RZPFAIL1", email: "failed.payer@example.com", contact: "+919846012345", error_description: "Card declined" } } } });
    const sig = createHmac("sha256", "hook").update(body).digest("hex");
    expect((await razorpayPost(new Request("https://shop/api/webhooks/razorpay", { method: "POST", headers: { "x-razorpay-signature": sig }, body }))).status).toBe(200);
    await flushReports();
    expect(all()).toMatch(/Payment failed/);
    expect(all()).toContain(o.order_number);
    for (const bad of ["failed.payer@example.com", "9846012345", "pay_FAILED1", "order_RZPFAIL1"]) expect(all()).not.toContain(bad);
  });

  it("reports an email that finally failed, without the address", async () => {
    process.env.SENTRY_DSN = DSN;
    Object.assign(process.env, { EMAIL_ENABLED: "true", EMAIL_PROVIDER: "resend", RESEND_API_KEY: "re_test", EMAIL_FROM: "Amaris <orders@example.com>", WHATSAPP_ENABLED: "false" });
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ message: "Invalid `to` field: shop.owner@example.com" }), { status: 422 }));
    await db.settings.save({ ...(await db.settings.get()), admin_email: "shop.owner@example.com" });
    notify.shop("monitor-test", "Test alert", "Body");
    await settleNotifications();
    // On Postgres the send runs in the background queue: wait until it has failed (at most 5 s)
    let failed = (await notifyStore.list({ status: "failed", page: 1 })).rows;
    for (let i = 0; i < 50 && !failed.length; i++) {
      await processQueue();
      await new Promise((r) => setTimeout(r, 100));
      failed = (await notifyStore.list({ status: "failed", page: 1 })).rows;
    }
    expect(failed.length).toBeGreaterThan(0);
    // On Postgres the send runs in the background queue: wait for its report (at most 3 s)
    for (let i = 0; i < 30 && !/message could not be sent/i.test(all()); i++) {
      await flushReports();
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(all()).toMatch(/message could not be sent/i);
    expect(all()).not.toContain("shop.owner@example.com");
  });
});
