import "server-only";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { ORDERS_COOKIE, readOrdersCookie, validOrderKey } from "@/lib/customer/tokens";
import type { OrderWithItems } from "@/types";

/** The signed-in customer's orders. */
export async function listMyOrders(): Promise<OrderWithItems[]> {
  const user = await getUser();
  return user ? db.shop.ordersOf(user.id) : [];
}

/**
 * One order, only for the person it belongs to:
 *   - the signed-in customer who placed it (or a guest order once their email is confirmed), or
 *   - the browser it was placed from (signed cookie), or
 *   - the link in the order email (signed key).
 * Anyone else gets null, so the page shows "not found".
 */
export async function getOrder(id: string, key?: string): Promise<OrderWithItems | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const order = await db.orders.get(id);
  if (!order) return null;
  if (key && (await validOrderKey(id, key))) return order;
  if ((await readOrdersCookie((await cookies()).get(ORDERS_COOKIE)?.value)).includes(id)) return order;
  const user = await getUser();
  if (user && order.user_id === user.id && (order.by_account || user.email_verified_at)) return order;
  return null;
}
