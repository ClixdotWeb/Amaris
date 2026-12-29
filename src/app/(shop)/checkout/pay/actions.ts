"use server";
import { randomUUID } from "node:crypto";
import { getOrder } from "@/lib/data/orders";
import { TEST_PAYMENTS } from "@/lib/data/mode";
import { getSettings } from "@/lib/data/settings";
import { codAllowed } from "@/lib/cod";
import { confirmFromCashfree, confirmOrder } from "@/lib/payments";
import { db } from "@/lib/db";
import { cashfreeConfig, createCfOrder, fetchCfOrder, terminateCfOrder, type CashfreeEnv, type CfOrder } from "@/lib/cashfree";
import { HOLD_MS } from "@/lib/db/dev/stock";
import { indianPhone } from "@/lib/notifications/phone";
import { site } from "@/config/site";
import type { OrderWithItems } from "@/types";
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
  // A Cashfree window opened earlier could still be paid: close it first, so the customer can't pay twice
  const online = await closeOnlinePayment(order);
  if (online) return online;
  const r = await confirmOrder(order.id, "cod", { fee: s.cod_fee ?? 0 });
  if (r.status === "out_of_stock" || r.status === "refused") return { error: r.error };
  if (r.status === "not_found") return { error: "Order not found." };
  return { ok: true };
}

/**
 * Before cash on delivery: every Cashfree attempt of this order must be closed. PAID → the order is confirmed as an online
 * payment instead (returned as done). ACTIVE → terminated. Can't tell (Cashfree unreachable, termination still running)
 * → COD waits. null = nothing open, go ahead with COD.
 */
async function closeOnlinePayment(order: OrderWithItems): Promise<{ ok?: true; error?: string } | null> {
  if (!order.gateway_order_ids?.length || !cashfreeConfig().ok) return null;
  const wait = { error: "We couldn't close the online payment you started. Please try again in a minute." };
  const paidOnline = async () => {
    const r = await confirmFromCashfree(order.id);
    return r.status === "paid" || r.status === "already" ? { ok: true as const } : { error: "We couldn't confirm your online payment automatically. Please contact us; don't pay again." };
  };
  try {
    for (const id of order.gateway_order_ids) {
      let cf = await fetchCfOrder(id);
      if (cf?.status === "ACTIVE") cf = await terminateCfOrder(id);
      if (cf?.status === "PAID") return paidOnline();
      if (cf?.status === "ACTIVE" || cf?.status === "TERMINATION_REQUESTED") return wait;
    }
  } catch (e) {
    void report("warning", "Could not close a Cashfree order before cash on delivery", { order: order.order_number }, e);
    return wait;
  }
  return null;
}

export type OnlinePayment = { sessionId: string; mode: CashfreeEnv };

const UNAVAILABLE = "Online payment isn't available right now. Please contact us.";
const START_FAILED = "Could not start the payment. Please try again in a moment.";

/** Customer details as Cashfree wants them: id letters/digits, name 3+ characters, a 10-digit phone. */
function cashfreeCustomer(order: OrderWithItems) {
  const digits = order.phone.replace(/\D/g, "");
  return {
    id: `c${order.user_id.replace(/[^a-zA-Z0-9]/g, "")}`.slice(0, 50),
    name: order.shipping_address.full_name.trim().length >= 3 ? order.shipping_address.full_name.trim().slice(0, 100) : "Customer",
    email: order.email,
    phone: (indianPhone(order.phone)?.slice(-10) ?? digits.slice(-10)) || "0000000000",
  };
}

const usable = (cf: CfOrder, order: OrderWithItems) => cf.status === "ACTIVE" && !!cf.sessionId && cf.shopOrderId === order.id && cf.currency === "INR" && cf.amountPaise === order.total;

/**
 * Opens (or reopens) the Cashfree payment for this order. The amount comes from the saved order, never the browser.
 * One Cashfree order per attempt: an ACTIVE one is reused (also by parallel requests); a new one is made only after the
 * last one EXPIRED or was TERMINATED, so a customer can't be charged twice through two open Cashfree orders.
 */
export async function startOnlinePayment(orderId: string, key?: string): Promise<{ payment?: OnlinePayment; paid?: true; error?: string }> {
  const order = await getOrder(String(orderId), key ? String(key) : undefined);
  if (!order) return { error: "Order not found." };
  if (order.status === "cancelled") return { error: CLOSED };
  if (order.status !== "pending_payment") return { paid: true };
  const cfg = cashfreeConfig();
  if (!cfg.ok) return { error: UNAVAILABLE };
  if (!rateLimit(`pay:${await clientIp()}`, 40, 600).ok) return { error: "Too many tries. Please wait a few minutes." };
  // Before any money moves: the items and coupon must still be free, and they stay held while the customer pays
  const held = await db.shop.holdForPayment(order.id);
  if (!held.ok) return { error: held.error };
  const make = (cfOrderId: string) =>
    createCfOrder({
      cfOrderId,
      shopOrderId: order.id,
      orderNumber: order.order_number,
      amountPaise: order.total,
      customer: cashfreeCustomer(order),
      returnUrl: `${site.url}/checkout/pay/${order.id}?cf_return=1`,
      notifyUrl: site.url.startsWith("https://") ? `${site.url}/api/webhooks/cashfree` : null,
      expiresAt: new Date(Date.now() + HOLD_MS), // the same 20 minutes the items and coupon are held
    });
  try {
    let current = order.gateway_order_id ?? null;
    for (let tries = 0; tries < 3; tries++) {
      if (current) {
        const cf = (await fetchCfOrder(current)) ?? (await make(current)); // claimed by a parallel request but not made yet
        if (cf.status === "PAID") {
          const r = await confirmFromCashfree(order.id);
          return r.status === "paid" || r.status === "already" ? { paid: true } : { error: "We couldn't confirm this payment automatically. Please contact us; don't pay again." };
        }
        if (usable(cf, order)) return { payment: { sessionId: cf.sessionId!, mode: cfg.env } };
        if (cf.status === "ACTIVE" || cf.status === "TERMINATION_REQUESTED") {
          void report("error", "Cashfree order can't be used for this shop order", { order: order.order_number, cashfree_status: cf.status });
          return { error: START_FAILED };
        }
        // EXPIRED or TERMINATED: nothing can be paid on it any more, so a new attempt is safe
      }
      const claim = await db.shop.claimGatewayOrder(order.id, current, cfg.env);
      if (!claim) {
        const now = await db.orders.get(order.id);
        return now && now.status !== "cancelled" ? { paid: true } : { error: CLOSED };
      }
      if (!claim.isNew) {
        current = claim.cfOrderId; // another request moved on first: use theirs
        continue;
      }
      const made = await make(claim.cfOrderId);
      if (usable(made, order)) return { payment: { sessionId: made.sessionId!, mode: cfg.env } };
      void report("error", "New Cashfree order is not usable", { order: order.order_number, cashfree_status: made.status });
      return { error: START_FAILED };
    }
    return { error: START_FAILED };
  } catch (e) {
    console.error("[cashfree] could not start a payment", order.order_number, e instanceof Error ? e.message : e);
    void report("error", "Could not start a Cashfree payment", { order: order.order_number }, e);
    return { error: START_FAILED };
  }
}

/**
 * After the Cashfree window closes (paid, failed, closed or redirected): asks Cashfree on the server. The browser's
 * own result is never trusted.
 */
export async function checkOnlinePayment(orderId: string, key?: string): Promise<{ paid?: true; pending?: true; error?: string }> {
  const order = await getOrder(String(orderId), key ? String(key) : undefined);
  if (!order) return { error: "Order not found." };
  if (order.status === "cancelled") return { error: CLOSED };
  if (order.status !== "pending_payment") return { paid: true };
  if (!rateLimit(`paycheck:${await clientIp()}`, 60, 600).ok) return { error: "Too many tries. Please wait a few minutes." };
  const r = await confirmFromCashfree(order.id);
  if (r.status === "paid" || r.status === "already") return { paid: true };
  if (r.status === "pending") return { pending: true };
  if (r.status === "error") return { error: "We couldn't reach the payment service. If you paid, your order is confirmed automatically within a few minutes; please don't pay again." };
  return { error: "We couldn't confirm this payment automatically. Please contact us; don't pay again." };
}

/** Local development only: a pretend online payment. Nothing is charged; the order is confirmed as Cashfree would. */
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
