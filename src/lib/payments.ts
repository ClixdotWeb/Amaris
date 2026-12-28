import "server-only";
import { db, type PayResult } from "@/lib/db";
import { notify } from "@/lib/notifications";

/**
 * Confirms an order and tells the customer and the shop (in the background). Called by the browser's return from
 * Razorpay, by the webhook, and for cash on delivery; only the first call for a payment changes anything.
 */
export async function confirmOrder(orderId: string, paymentRef: string, cod?: { fee: number }): Promise<PayResult> {
  const r = await db.shop.payOrder(orderId, paymentRef, cod);
  if (r.status === "paid") {
    notify.order(r.order.id);
    if (r.short.length)
      notify.shop(
        `short:${r.order.id}`,
        `Stock problem on ${r.order.order_number}`,
        `${r.order.order_number} is paid, but there isn't enough stock for: ${r.short.join(", ")}.\nGet more, or refund those items in Razorpay (payment ${r.order.razorpay_payment_id}).`,
        r.order.id,
      );
    if (r.couponOver)
      notify.shop(
        `coupon:${r.order.id}`,
        `Coupon over its limit on ${r.order.order_number}`,
        `${r.order.order_number} is paid with coupon ${r.couponOver}, which had already reached its usage limit. The discount was kept because the payment was already made.`,
        r.order.id,
      );
  } else if (r.status === "attention") {
    notify.shop(
      `payment:${paymentRef}`,
      `Check a payment on ${r.order.order_number}`,
      `Payment ${paymentRef} arrived, but ${r.order.order_number} was already "${r.order.status}". Look it up in Razorpay and refund it if needed.`,
      r.order.id,
    );
  }
  return r;
}
