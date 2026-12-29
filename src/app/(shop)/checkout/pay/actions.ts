"use server";
import { randomUUID } from "node:crypto";
import { getOrder } from "@/lib/data/orders";
import { TEST_PAYMENTS } from "@/lib/data/mode";
import { getSettings } from "@/lib/data/settings";
import { codAllowed } from "@/lib/cod";
import { confirmOrder } from "@/lib/payments";
import { db } from "@/lib/db";
import { razorpay, razorpayConfigured, razorpayKeyId } from "@/lib/razorpay";
import { clientIp } from "@/lib/clientIp";
import { rateLimit } from "@/lib/admin/rateLimit";
import { report } from "@/lib/monitoring";

const CLOSED = "This order can't be paid any more. Please place it again.";

/** Cash on delivery: the order is confirmed now and the money is collected by India Post. */
export async function placeCodOrder(orderId: string, key?: string): Promise<{ ok?: true; error?: string }> {
  const order = await getOrder(String(orderId), key ? String(key) : undefined);
  if (!order) return { error: "Order not found." };
  if (order.status === "cancelled") return { error: CLOSED };
  if (order.status !== "pending_payment") return { ok: true }; // already done
  const s = await getSettings();
  const check = codAllowed(s, order);
  if (!check.ok) return { error: check.reason };
  const r = await confirmOrder(order.id, "cod", { fee: s.cod_fee ?? 0 });
  if (r.status === "out_of_stock" || r.status === "refused") return { error: r.error };
  if (r.status === "not_found") return { error: "Order not found." };
  return { ok: true };
}

export type OnlinePayment = {
  key: string;
  order_id: string;
  amount: number;
  currency: "INR";
  description: string;
  prefill: { name: string; email: string; contact: string };
};

/** Opens (or reopens) the Razorpay order for this order. The amount comes from the saved order, never the browser. */
export async function startOnlinePayment(orderId: string, key?: string): Promise<{ payment?: OnlinePayment; paid?: true; error?: string }> {
  const order = await getOrder(String(orderId), key ? String(key) : undefined);
  if (!order) return { error: "Order not found." };
  if (order.status === "cancelled") return { error: CLOSED };
  if (order.status !== "pending_payment") return { paid: true };
  if (!razorpayConfigured()) return { error: "Online payment isn't available right now. Please contact us." };
  if (!rateLimit(`pay:${await clientIp()}`, 40, 600).ok) return { error: "Too many tries. Please wait a few minutes." };
  // Before any money moves: the items and coupon must still be free, and they stay held while the customer pays
  const held = await db.shop.holdForPayment(order.id);
  if (!held.ok) return { error: held.error };
  let rid = order.razorpay_order_id;
  if (!rid) {
    try {
      const r = await razorpay().orders.create({
        amount: order.total, // paise
        currency: "INR",
        receipt: order.order_number,
        payment_capture: true,
        notes: { order_id: order.id, order_number: order.order_number },
      });
      rid = r.id;
      await db.shop.setRazorpayOrder(order.id, rid);
    } catch (e) {
      console.error("[razorpay] could not create order", order.order_number, e);
      void report("error", "Could not start a Razorpay payment", { order: order.order_number }, e);
      return { error: "Could not start the payment. Please try again in a moment." };
    }
  }
  return {
    payment: {
      key: razorpayKeyId(),
      order_id: rid,
      amount: order.total,
      currency: "INR",
      description: `Order ${order.order_number}`,
      prefill: { name: order.shipping_address.full_name, email: order.email, contact: order.phone },
    },
  };
}

/** Local development only: a pretend online payment. Nothing is charged; the order is confirmed as Razorpay would. */
export async function payTestOrder(orderId: string, method: string, key?: string): Promise<{ ok?: true; error?: string }> {
  if (!TEST_PAYMENTS) return { error: "Test payments are switched off." };
  if (!["upi", "card", "netbanking"].includes(method)) return { error: "Something went wrong." };
  const order = await getOrder(String(orderId), key ? String(key) : undefined);
  if (!order) return { error: "Order not found." };
  if (order.status === "cancelled") return { error: CLOSED };
  if (order.status !== "pending_payment") return { ok: true };
  await confirmOrder(order.id, `test_${method}_${randomUUID().slice(0, 8)}`);
  return { ok: true };
}
