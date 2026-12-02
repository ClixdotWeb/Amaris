import "server-only";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/data/settings";
import type { OrderEvent, OrderEventType, OrderWithItems, ShopSettings } from "@/types";
import { channelProblem } from "./config";
import { indianPhone } from "./phone";
import { notifyStore } from "./store";
import type { Audience, Channel, NewNotification, NotificationEvent } from "./types";

/** Who hears about what. */
const ROUTES: Record<OrderEventType, { customer: Channel[]; admin: Channel[] }> = {
  order_paid: { customer: ["email", "whatsapp"], admin: ["email", "whatsapp"] },
  order_cod: { customer: ["email", "whatsapp"], admin: ["email", "whatsapp"] },
  cod_confirmed: { customer: ["whatsapp"], admin: [] },
  payment_failed: { customer: ["email", "whatsapp"], admin: [] },
  shipped: { customer: ["email", "whatsapp"], admin: [] },
  out_for_delivery: { customer: ["whatsapp"], admin: [] },
  delivered: { customer: ["email", "whatsapp"], admin: [] },
  cancelled: { customer: ["email", "whatsapp"], admin: ["email"] },
  refunded: { customer: ["email", "whatsapp"], admin: ["email"] },
};
/** Customers often try again at once after a failed payment; the retry link waits this long and isn't sent if they paid. */
export const PAYMENT_RETRY_DELAY_MS = 10 * 60_000;

export const DEFAULT_LOW_STOCK = 3;
export const lowStockThreshold = (s: ShopSettings) => s.low_stock_threshold ?? DEFAULT_LOW_STOCK;
export const adminEmail = (s: ShopSettings) => s.admin_email?.trim() || process.env.ADMIN_NOTIFY_EMAIL?.trim() || "";
export const adminWhatsapp = (s: ShopSettings) => indianPhone(s.admin_whatsapp) ?? "";

async function customerRow(o: OrderWithItems, e: OrderEvent, channel: Channel): Promise<NewNotification> {
  const key = `${e.type}${e.ref ? `:${e.ref}` : ""}:${o.id}:${channel}:customer`;
  const base = { key, event: e.type, channel, audience: "customer" as Audience, order_id: o.id };
  const not_before = e.type === "payment_failed" ? new Date(new Date(e.at).getTime() + PAYMENT_RETRY_DELAY_MS).toISOString() : undefined;
  if (channel === "email") return { ...base, recipient: o.email, not_before, skip: channelProblem("email") };
  const phone = indianPhone(o.phone);
  let skip: string | null;
  if (!phone) skip = "Not an Indian mobile number.";
  else if (!o.whatsapp_consent) skip = "The customer didn't agree to WhatsApp messages.";
  else if (await notifyStore.isOptedOut(phone)) skip = "The customer replied STOP.";
  else skip = channelProblem("whatsapp");
  return { ...base, recipient: phone ?? o.phone, not_before, skip };
}

export function adminRow(event: NotificationEvent, key: string, channel: Channel, s: ShopSettings, extra: Partial<NewNotification> = {}): NewNotification {
  const to = channel === "email" ? adminEmail(s) : adminWhatsapp(s);
  return {
    key: `${key}:${channel}:admin`,
    event,
    channel,
    audience: "admin",
    recipient: to || "—",
    skip: to ? channelProblem(channel) : channel === "email" ? "No admin email is set." : "No admin WhatsApp number is set.",
    ...extra,
  };
}

/** Every message an order's history calls for. Asking again gives the same keys, so nothing is sent twice. */
export async function planOrder(o: OrderWithItems, since?: string): Promise<NewNotification[]> {
  const s = await getSettings();
  const rows: NewNotification[] = [];
  for (const e of o.events ?? []) {
    if (since && e.at < since) continue;
    for (const c of ROUTES[e.type].customer) rows.push(await customerRow(o, e, c));
    for (const c of ROUTES[e.type].admin) rows.push(adminRow(e.type, `${e.type}:${o.id}`, c, s, { order_id: o.id }));
    if (e.type === "order_paid" || e.type === "order_cod") {
      const low = await db.inventory.lowAfterSale(o.id, lowStockThreshold(s));
      if (low.length) rows.push(adminRow("low_stock", `low_stock:${o.id}`, "email", s, { order_id: o.id, data: { lines: low.map(stockLine) } }));
    }
  }
  return rows;
}

export const stockLine = (m: { product_name: string; label: string | null; stock_after: number }) =>
  `${m.product_name}${m.label ? ` (${m.label})` : ""}: ${m.stock_after} left`;
