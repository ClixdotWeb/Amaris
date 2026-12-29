import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyPaymentSignature } from "@/lib/razorpay";
import { db } from "@/lib/db";
import { confirmOrder } from "@/lib/payments";
import { report } from "@/lib/monitoring";

const bodySchema = z.object({
  razorpay_order_id: z.string().max(100),
  razorpay_payment_id: z.string().max(100),
  razorpay_signature: z.string().max(200),
});

/**
 * Called by the browser after Razorpay Checkout succeeds. The signature proves the payment is real and belongs to
 * that Razorpay order, so no sign-in is needed.
 */
export async function POST(req: Request) {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = parsed.data;

  if (!verifyPaymentSignature(razorpay_order_id, razorpay_payment_id, razorpay_signature)) {
    void report("warning", "Payment verification failed: bad signature from the browser");
    return NextResponse.json({ error: "Payment verification failed." }, { status: 400 });
  }

  const order = await db.shop.orderByRazorpayId(razorpay_order_id);
  if (!order) return NextResponse.json({ error: "Order not found." }, { status: 404 });
  const r = await confirmOrder(order.id, razorpay_payment_id);
  if (r.status === "not_found") return NextResponse.json({ error: "Order not found." }, { status: 404 });
  if (r.status === "attention")
    return NextResponse.json({ error: `Your payment arrived, but order ${order.order_number} was already closed. Please contact us.` }, { status: 409 });
  return NextResponse.json({ orderId: order.id });
}
