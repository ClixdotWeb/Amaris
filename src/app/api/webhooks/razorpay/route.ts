import { NextResponse } from "next/server";
import { verifyWebhookSignature } from "@/lib/razorpay";
import { db } from "@/lib/db";
import { confirmOrder } from "@/lib/payments";
import { notify } from "@/lib/notifications";
import { report } from "@/lib/monitoring";

/**
 * Backup path: Razorpay calls this even if the customer closes the browser before /api/checkout/verify runs.
 * Razorpay Dashboard → Webhooks:  https://<domain>/api/webhooks/razorpay   Events: payment.captured, payment.failed
 * An error (500) makes Razorpay send it again later, so a payment is never lost.
 */
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyWebhookSignature(raw, req.headers.get("x-razorpay-signature") ?? "")) {
    void report("warning", "Razorpay webhook with a bad signature (wrong RAZORPAY_WEBHOOK_SECRET, or not from Razorpay)");
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  if (event.event === "payment.captured") {
    const payment = event.payload?.payment?.entity;
    if (!payment?.order_id || !payment?.id) return NextResponse.json({ ok: true });
    const order = await db.shop.orderByRazorpayId(payment.order_id);
    if (!order) {
      console.error(`[razorpay] payment ${payment.id} for unknown Razorpay order ${payment.order_id}`);
      void report("error", "Razorpay payment for an order this shop doesn't know");
      return NextResponse.json({ ok: true });
    }
    if (order.status === "pending_payment" && (payment.amount !== order.total || payment.currency !== "INR")) {
      console.error(`[razorpay] payment ${payment.id} does not match ${order.order_number}`);
      void report("error", "Payment amount does not match the order; the order was not confirmed", { order: order.order_number });
      notify.shop(`amount:${payment.id}`, `Check a payment on ${order.order_number}`, `Payment ${payment.id} is for a different amount than the order. The order was not confirmed.`, order.id);
      return NextResponse.json({ ok: true });
    }
    await confirmOrder(order.id, payment.id);
  } else if (event.event === "payment.failed") {
    // The customer gets a link to try again (once per order, and only if it is still unpaid a little later)
    const rid = event.payload?.payment?.entity?.order_id;
    const order = typeof rid === "string" ? await db.shop.orderByRazorpayId(rid) : null;
    if (order) void report("warning", "Payment failed", { order: order.order_number, reason: String(event.payload?.payment?.entity?.error_description ?? "") });
    if (order && (await db.shop.paymentFailed(order.id))) notify.order(order.id);
  }
  return NextResponse.json({ ok: true });
}
