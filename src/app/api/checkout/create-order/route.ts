import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { fromOwnSite } from "@/lib/sameOrigin";
import { checkoutSchema } from "@/lib/validation";
import { CheckoutError, priceCart } from "@/lib/checkout";
import { getUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { clientIp } from "@/lib/clientIp";
import { rateLimit } from "@/lib/admin/rateLimit";
import { CART_COOKIE } from "@/lib/notifications/carts";
import { indianPhone } from "@/lib/notifications/phone";
import { ORDERS_COOKIE, ORDERS_COOKIE_DAYS, addToOrdersCookie, readOrdersCookie } from "@/lib/customer/tokens";

/**
 * Saves the order as "awaiting payment": prices, stock, coupon and shipping are worked out again on the server.
 * Then the customer goes to the payment page (/checkout/pay/[orderId]). Guests and signed-in customers.
 */
export async function POST(req: Request) {
  if (!fromOwnSite(req)) return NextResponse.json({ error: "Please place the order from the checkout page." }, { status: 403 });
  if (!rateLimit(`order:${await clientIp()}`, 20, 600).ok)
    return NextResponse.json({ error: "Too many orders. Please wait a few minutes." }, { status: 429 });

  const parsed = checkoutSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Please check your details.", issues: parsed.error.issues }, { status: 400 });
  const input = parsed.data;
  const user = await getUser();

  let priced;
  try {
    priced = await priceCart(input);
  } catch (e) {
    if (e instanceof CheckoutError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
  const phone = (input.address.country === "IN" && indianPhone(input.address.phone)) || input.address.phone;
  const address = { ...input.address, phone, line2: input.address.line2 || null };
  const jar = await cookies();
  const whatsappConsent = input.whatsappConsent === true && !!indianPhone(phone);
  // Everything that makes up the order: the same checkout sent again reuses the unpaid order instead of a new one
  const checkoutHash = createHash("sha256")
    .update(
      JSON.stringify({
        user: user?.id ?? null,
        email: input.email.trim().toLowerCase(),
        address,
        items: priced.items,
        totals: [priced.subtotal, priced.stitchingTotal, priced.shippingFee, priced.discount, priced.total],
        coupon: priced.couponCode,
        notes: input.customerNotes ?? null,
        whatsappConsent,
      }),
    )
    .digest("base64url");
  const order = await db.shop.createOrder({
    customer_id: user?.id ?? null,
    email: input.email,
    phone,
    full_name: input.address.full_name,
    shipping_address: address,
    items: priced.items,
    subtotal: priced.subtotal,
    stitching_total: priced.stitchingTotal,
    shipping_fee: priced.shippingFee,
    discount: priced.discount,
    coupon_code: priced.couponCode,
    total: priced.total,
    is_international: priced.isInternational,
    customer_notes: input.customerNotes ?? null,
    whatsapp_consent: whatsappConsent,
    cart_id: jar.get(CART_COOKIE)?.value.slice(0, 64) ?? null,
    checkout_hash: checkoutHash,
    attempt_id: input.attemptId ?? null,
    reuse_ids: await readOrdersCookie(jar.get(ORDERS_COOKIE)?.value),
  });
  if (!order.ok) return NextResponse.json({ error: order.error }, { status: 400 });
  if (user && input.saveAddress && !order.reused) await db.accounts.saveAddress(user.id, address);

  // This browser may see the order (payment page, confirmation, invoice)
  jar.set(ORDERS_COOKIE, await addToOrdersCookie(jar.get(ORDERS_COOKIE)?.value, order.id), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: ORDERS_COOKIE_DAYS * 86_400,
  });
  return NextResponse.json({ orderId: order.id, orderNumber: order.order_number });
}
