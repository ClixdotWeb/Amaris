import "server-only";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/data/settings";
import type { StockMovement } from "@/types";
import { channelProblem } from "./config";
import { adminRow, lowStockThreshold, planOrder, stockLine } from "./plan";
import { notifyStore } from "./store";
import type { NewNotification } from "./types";
import { processQueue } from "./worker";

/**
 * The one place messages are sent from. Each call returns at once and never throws: the message is put in a queue
 * in the database and sent in the background (worker.ts), so email or WhatsApp trouble can't touch an order.
 */
const pending = new Set<Promise<unknown>>();
function background(what: string, fn: () => Promise<unknown>): void {
  const p: Promise<unknown> = Promise.resolve()
    .then(fn)
    .catch((e) => console.error(`[notify] ${what}:`, e instanceof Error ? e.message : e))
    .finally(() => pending.delete(p));
  pending.add(p);
}
async function enqueue(rows: NewNotification[]) {
  // A message that couldn't be queued for an order is found again by the sweep in worker.ts
  if ((await notifyStore.add(rows)) > 0) void processQueue();
}

export const notify = {
  /** Something happened to an order (its `events` list says what). */
  order(orderId: string) {
    background("order", async () => {
      const o = await db.orders.get(orderId);
      if (!o) return;
      if (o.events?.some((e) => e.type === "order_paid" || e.type === "order_cod"))
        await notifyStore
          .closeCarts({ cartId: o.cart_id, customerId: o.by_account ? o.user_id : null, email: o.email })
          .catch((e) => console.error("[notify] cart:", e instanceof Error ? e.message : e));
      await enqueue(await planOrder(o));
    });
  },
  signup(customerId: string, email: string) {
    background("signup", () =>
      enqueue([{ key: `signup:${customerId}:email:customer`, event: "signup", channel: "email", audience: "customer", recipient: email, data: { customerId }, skip: channelProblem("email") }]),
    );
  },
  /** Each request is its own message (requests are rate limited). */
  passwordReset(customerId: string, email: string) {
    background("password reset", () =>
      enqueue([{ key: `password_reset:${randomUUID()}:email:customer`, event: "password_reset", channel: "email", audience: "customer", recipient: email, data: { customerId }, skip: channelProblem("email") }]),
    );
  },
  /** A stock figure changed by hand. */
  stock(m: StockMovement) {
    background("low stock", async () => {
      const s = await getSettings();
      const low = lowStockThreshold(s);
      if (m.stock_after > low || m.stock_after - m.change <= low) return;
      await enqueue([adminRow("low_stock", `low_stock:${m.id}`, "email", s, { data: { lines: [stockLine(m)] } })]);
    });
  },
  /** Something the shop has to look at. `key` stops repeats. */
  shop(key: string, subject: string, text: string, orderId?: string) {
    background("shop alert", async () => {
      await enqueue([adminRow("shop_notice", `shop_notice:${key}`, "email", await getSettings(), { order_id: orderId ?? null, data: { subject, text } })]);
    });
  },
};

/** Waits for everything above to be queued (tests). */
export async function settleNotifications() {
  while (pending.size) await Promise.all([...pending]);
}
