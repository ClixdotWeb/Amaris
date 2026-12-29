import { NextResponse } from "next/server";
import { verifyCashfreeWebhook } from "@/lib/cashfree";
import { db } from "@/lib/db";
import { confirmFromCashfree } from "@/lib/payments";
import { notify } from "@/lib/notifications";
import { report } from "@/lib/monitoring";

export const dynamic = "force-dynamic";

/**
 * Cashfree webhook (Dashboard → Developers → Webhooks): https://<domain>/api/webhooks/cashfree
 * Events: Success Payment, Failed Payment, User Dropped Payment.
 *
 * 1. The signature is checked on the RAW body (x-webhook-timestamp + body, HMAC-SHA256, Base64) before parsing.
 * 2. The body only says which order to look at: whether it is paid is asked of Cashfree itself (confirmFromCashfree),
 *    so duplicate, late, out-of-order or replayed webhooks can't change anything wrongly.
 * 3. Cashfree unreachable → 500, so Cashfree sends it again later. Anything else → 200 (no endless retries).
 */
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyCashfreeWebhook(raw, req.headers.get("x-webhook-signature"), req.headers.get("x-webhook-timestamp"))) {
    void report("warning", "Cashfree webhook with a bad signature (wrong CASHFREE_SECRET_KEY, or not from Cashfree)");
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  let event: { type?: string; data?: { order?: { order_id?: unknown } } };
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const cfOrderId = typeof event.data?.order?.order_id === "string" ? event.data.order.order_id : null;
  if (!cfOrderId) return NextResponse.json({ ok: true });
  const order = await db.shop.orderByGatewayOrderId(cfOrderId);
  if (!order) {
    void report("error", "Cashfree webhook for an order this shop doesn't know", { type: String(event.type ?? "") });
    return NextResponse.json({ ok: true });
  }

  if (event.type === "PAYMENT_SUCCESS_WEBHOOK") {
    const r = await confirmFromCashfree(order.id);
    if (r.status === "error") return NextResponse.json({ ok: false }, { status: 500 });
  } else if (event.type === "PAYMENT_FAILED_WEBHOOK" || event.type === "PAYMENT_USER_DROPPED_WEBHOOK") {
    // Never undoes anything: only an order still waiting for payment gets the note (and, once, a link to try again)
    const failed = order.status === "pending_payment" ? await db.shop.paymentFailed(order.id) : null;
    if (failed) {
      void report("warning", event.type === "PAYMENT_FAILED_WEBHOOK" ? "Payment failed" : "Payment window closed by the customer", { order: order.order_number });
      notify.order(order.id);
    }
  }
  return NextResponse.json({ ok: true });
}
