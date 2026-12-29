import "server-only";
import { db, type PayResult } from "@/lib/db";
import type { OrderWithItems } from "@/types";
import { notify } from "@/lib/notifications";
import { report } from "@/lib/monitoring";
import { cashfreeConfigured, fetchCfOrder, fetchCfPayments, type CfOrder } from "@/lib/cashfree";

import { paymentRefOf } from "@/lib/paymentRef";
export { paymentRefOf };

/**
 * Confirms an order and tells the customer and the shop (in the background). Called once Cashfree's own records show
 * the payment (see confirmFromCashfree), and for cash on delivery; only the first call for a payment changes anything.
 */
export async function confirmOrder(orderId: string, paymentRef: string, cod?: { fee: number }): Promise<PayResult> {
  const r = await db.shop.payOrder(orderId, paymentRef, cod);
  if (r.status === "paid") {
    notify.order(r.order.id);
    if (r.short.length) void report("warning", "Paid without enough stock; restock or refund", { order: r.order.order_number });
    if (r.couponOver) void report("warning", "Paid with a coupon over its limit", { order: r.order.order_number, coupon: r.couponOver });
    if (r.short.length)
      notify.shop(
        `short:${r.order.id}`,
        `Stock problem on ${r.order.order_number}`,
        `${r.order.order_number} is paid, but there isn't enough stock for: ${r.short.join(", ")}.\nGet more, or refund those items in the Cashfree dashboard (payment ${paymentRefOf(r.order)}).`,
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
    if (r.first) void report("error", "Payment arrived for an order that is already closed or paid; check and refund in Cashfree", { order: r.order.order_number, status: r.order.status });
    notify.shop(
      `payment:${paymentRef}`,
      `Check a payment on ${r.order.order_number}`,
      `Payment ${paymentRef} arrived, but ${r.order.order_number} was already "${r.order.status}". Look it up in the Cashfree dashboard and refund it if needed.`,
      r.order.id,
    );
  }
  return r;
}

export type CashfreeCheck =
  | { status: "paid" | "already" | "attention"; order: OrderWithItems }
  | { status: "pending" }
  | { status: "mismatch" }
  | { status: "not_found" }
  | { status: "error"; error: string };

/** Does this Cashfree order really belong to this shop order, for exactly its amount, in rupees? */
function matches(cf: CfOrder, order: OrderWithItems, cfOrderId: string) {
  return cf.cfOrderId === cfOrderId && cf.shopOrderId === order.id && cf.currency === "INR" && cf.amountPaise === order.total;
}

/**
 * The only way an online order becomes paid: ask Cashfree (never the browser, never the webhook body alone) about each
 * of the order's Cashfree attempts. An attempt counts when Cashfree says PAID, the id, shop order, amount and currency
 * all match ours, and a SUCCESS payment of that amount in INR exists. Every PAID attempt is passed on, so a second
 * payment (e.g. a late success on an expired attempt) lands as "attention" for a refund instead of being lost.
 * Throws nothing: Cashfree being unreachable gives { status: "error" } (the webhook then answers 500 to be retried).
 */
export async function confirmFromCashfree(orderId: string): Promise<CashfreeCheck> {
  if (!cashfreeConfigured()) return { status: "error", error: "Cashfree is not configured" };
  const order = await db.orders.get(orderId);
  if (!order) return { status: "not_found" };
  const ids = order.gateway_order_ids ?? [];
  if (!ids.length) return { status: "pending" };
  let result: CashfreeCheck = { status: "pending" };
  for (const cfOrderId of ids) {
    let cf: CfOrder | null;
    let paid: { cfPaymentId: string } | undefined;
    try {
      cf = await fetchCfOrder(cfOrderId);
      if (!cf || cf.status !== "PAID") continue;
      if (!matches(cf, order, cfOrderId)) {
        result = { status: "mismatch" };
        void report("error", "Cashfree order paid with a different amount, currency or shop order; not confirmed", { order: order.order_number, cashfree_status: cf.status, currency: cf.currency });
        notify.shop(`mismatch:${cfOrderId}`, `Check a payment on ${order.order_number}`, `Cashfree shows a payment for ${order.order_number} that doesn't match the order (amount or currency). The order was not confirmed. Check it in the Cashfree dashboard.`, order.id);
        continue;
      }
      paid = (await fetchCfPayments(cfOrderId)).find((p) => p.status === "SUCCESS" && p.amountPaise === order.total && p.currency === "INR");
    } catch (e) {
      void report("warning", "Cashfree could not be reached to check a payment", { order: order.order_number }, e);
      return { status: "error", error: "Cashfree could not be reached" };
    }
    if (!paid) {
      result = { status: "mismatch" };
      void report("error", "Cashfree says PAID but has no matching successful payment; not confirmed", { order: order.order_number });
      continue;
    }
    const r = await confirmOrder(order.id, paid.cfPaymentId || cfOrderId);
    if (r.status === "paid" || r.status === "already" || r.status === "attention") {
      if (result.status !== "paid") result = { status: r.status, order: r.order };
    }
  }
  return result;
}

/** Every few minutes (from src/instrumentation.ts): the re-check below, once per server, errors reported. */
export function startPaymentRecheck() {
  const s = globalThis as unknown as { __amarisRecheckTimer?: ReturnType<typeof setInterval> };
  if (s.__amarisRecheckTimer) return;
  const run = () =>
    void reconcilePendingPayments({ minGapMs: 4 * 60_000 }).catch((e) => {
      console.error("[cashfree] payment re-check failed:", e instanceof Error ? e.message : e);
      void report("error", "Payment re-check failed", {}, e);
    });
  s.__amarisRecheckTimer = setInterval(run, 5 * 60_000);
  s.__amarisRecheckTimer.unref?.();
  setTimeout(run, 30_000).unref?.();
}

/** How far back unpaid orders are checked (orders close after 24 h; a payment can finish a little after). */
const RECHECK_HOURS = 26;
const g = globalThis as unknown as { __amarisRecheck?: Map<string, number> };
const lastChecked = (g.__amarisRecheck ??= new Map());

/**
 * If a webhook never arrives (or the customer closed the browser), payments are still recorded: every few minutes
 * the server asks Cashfree about unpaid orders that have a Cashfree attempt. Each order at most once per run.
 */
export async function reconcilePendingPayments(opts: { minGapMs?: number } = {}): Promise<{ checked: number; paid: number; errors: number }> {
  const out = { checked: 0, paid: 0, errors: 0 };
  if (!cashfreeConfigured()) return out;
  const since = new Date(Date.now() - RECHECK_HOURS * 3_600_000).toISOString();
  for (const o of (await db.shop.pendingGatewayOrders(since)).slice(0, 50)) {
    if (opts.minGapMs && Date.now() - (lastChecked.get(o.id) ?? 0) < opts.minGapMs) continue;
    lastChecked.set(o.id, Date.now());
    out.checked++;
    const r = await confirmFromCashfree(o.id);
    if (r.status === "paid") out.paid++;
    else if (r.status === "error") out.errors++;
  }
  return out;
}
