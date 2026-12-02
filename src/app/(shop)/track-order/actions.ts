"use server";
import { ORDER_STATUS_LABELS } from "@/components/account/OrderStatusLabel";
import { db } from "@/lib/db";
import { clientIp } from "@/lib/clientIp";
import { rateLimit } from "@/lib/admin/rateLimit";

export type TrackResult =
  | { error: string }
  | {
      orderNumber: string;
      status: string;
      carrier: string | null;
      consignment: string | null;
      dispatchedAt: string | null;
      isInternational: boolean;
    }
  | undefined;

/** Look up an order by order number + email, so guests on other devices can track too. */
export async function trackOrder(_: TrackResult, form: FormData): Promise<TrackResult> {
  const orderNumber = String(form.get("order_number") ?? "").trim().toUpperCase().slice(0, 20);
  const email = String(form.get("email") ?? "").trim().toLowerCase().slice(0, 200);
  if (!orderNumber || !email) return { error: "Enter your order number and email." };
  if (!rateLimit(`track:${await clientIp()}`, 20, 600).ok) return { error: "Too many tries. Please wait a few minutes." };

  const o = await db.shop.orderByNumber(orderNumber);
  if (!o || o.status === "pending_payment" || o.email.toLowerCase() !== email) return { error: "We couldn't find an order with those details." };
  return {
    orderNumber: o.order_number,
    status: ORDER_STATUS_LABELS[o.status],
    carrier: o.carrier,
    consignment: o.consignment_number,
    dispatchedAt: o.dispatched_at,
    isInternational: o.is_international,
  };
}
