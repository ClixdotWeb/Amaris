import "server-only";
import { randomUUID } from "node:crypto";
import type { Order, OrderItem, Product, ProductVariant, StockMovement } from "@/types";
import { matchVariant } from "@/lib/pricing";
import { variantLabel } from "./helpers";
import type { DevData } from "./store";

/** Stock rules shared by orders, payments and cancellations. Run inside mutateStore(), so they can't race. */

/** While a customer is paying, their items are kept for them this long (each Cashfree order expires after this long too). */
export const HOLD_MS = 20 * 60_000;
/** Orders never paid are closed after this long, so they don't pile up in the dashboard. */
const EXPIRE_MS = 24 * 3_600_000;

type Line = Pick<OrderItem, "product_id" | "product_name" | "product_type" | "quantity" | "length_metres" | "size" | "colour" | "dispatch_type">;

const round = (n: number) => Math.round(n * 10) / 10;
const amountOf = (it: Line) => (it.product_type === "running_material" ? (it.length_metres ?? 0) * it.quantity : it.quantity);

/** Where a line's stock is counted: its size / colour, or the product. null = not from stock (made from fabric ordered in). */
function stockAt(d: DevData, it: Line): { p: Product; v: ProductVariant | null; vs: ProductVariant[] } | null {
  const p = it.product_id ? d.products.find((x) => x.id === it.product_id) : null;
  if (!p) return null;
  const vs = d.variants.filter((v) => v.product_id === p.id);
  const v = matchVariant(vs, it);
  if (v) return { p, v, vs };
  // Custom-made pieces and pre-orders aren't sold from stock. A stitched suit is: its fabric comes off the shelf.
  if (it.product_type === "custom_made" || p.is_preorder) return null;
  return { p, v: null, vs };
}

const keyOf = (at: { p: Product; v: ProductVariant | null }) => at.v?.id ?? at.p.id;

/** When an unpaid order's hold on stock and its coupon started: placed, or last reused (see createOrder). */
const heldSince = (o: Pick<Order, "created_at" | "held_at">) => o.held_at ?? o.created_at;

/** A hold may be restarted only this long after the order was placed, so one order can't block stock or a coupon for ever. */
const RESTART_WITHIN_MS = 40 * 60_000;

/** The customer is paying (again) now: hold the items and coupon again, unless the order is too old for that. */
export function restartHold(o: Pick<Order, "created_at" | "held_at">) {
  if (Date.now() - new Date(o.created_at).getTime() <= RESTART_WITHIN_MS) o.held_at = new Date().toISOString();
}

/** Names of the lines there isn't enough stock for, counting all lines together and what other customers are paying for now. */
export function shortItems(d: DevData, lines: Line[], email: string, exceptOrderId?: string): string[] {
  const held = new Map<string, number>();
  const since = new Date(Date.now() - HOLD_MS).toISOString();
  const others = new Set(
    d.orders
      .filter((o) => o.id !== exceptOrderId && o.status === "pending_payment" && heldSince(o) >= since && o.email.toLowerCase() !== email.toLowerCase())
      .map((o) => o.id),
  );
  if (others.size)
    for (const it of d.order_items) {
      if (!others.has(it.order_id)) continue;
      const at = stockAt(d, it);
      if (at) held.set(keyOf(at), (held.get(keyOf(at)) ?? 0) + amountOf(it));
    }

  const need = new Map<string, { name: string; amount: number; stock: number }>();
  for (const it of lines) {
    const at = stockAt(d, it);
    if (!at || at.p.is_preorder || it.product_type === "custom_made") continue;
    const k = keyOf(at);
    const n = need.get(k) ?? { name: it.product_name, amount: 0, stock: at.v ? at.v.stock_qty : at.p.stock_qty };
    n.amount += amountOf(it);
    need.set(k, n);
  }
  return [...need].filter(([k, n]) => round(n.amount + (held.get(k) ?? 0)) > round(n.stock)).map(([, n]) => n.name);
}

/**
 * Has this coupon reached its usage limit? Counts paid uses plus unpaid orders other customers placed with it in the
 * last few minutes (they are paying right now), like stock holds. Codes without a limit are never used up.
 */
export function couponUsedUp(d: DevData, code: string, email: string, exceptOrderId?: string): boolean {
  return couponHeldUp(d, code, (o) => o.id === exceptOrderId || o.email.toLowerCase() === email.toLowerCase());
}

/** The same rule, skipping the unpaid orders `own` says belong to the asker (e.g. this browser's, for the cart preview). */
export function couponHeldUp(d: DevData, code: string, own: (o: Order) => boolean): boolean {
  const c = d.coupons.find((x) => x.code === code);
  if (!c || c.usage_limit == null) return false;
  const since = new Date(Date.now() - HOLD_MS).toISOString();
  const held = d.orders.filter((o) => o.status === "pending_payment" && o.coupon_code === code && heldSince(o) >= since && !own(o)).length;
  return c.used_count + held >= c.usage_limit;
}

/** Takes an order's items out of stock (-1) or puts them back (1), and records each change. */
export function moveStock(d: DevData, orderId: string, dir: 1 | -1, reason: StockMovement["reason"], note: Order["order_number"]) {
  for (const it of d.order_items.filter((i) => i.order_id === orderId)) {
    const at = stockAt(d, it);
    if (!at) continue;
    const { p, v, vs } = at;
    // Put back exactly what was taken: a short order may have taken less than it needed
    const taken =
      dir === 1
        ? -d.stock_movements
            .filter((m) => m.reason === "sale" && m.note === note && m.product_id === p.id && m.variant_id === (v?.id ?? null) && m.order_item_id === it.id)
            .reduce((s, m) => s + m.change, 0)
        : 0;
    const recorded = dir === 1 && d.stock_movements.some((m) => m.reason === "sale" && m.order_item_id === it.id);
    const amount = recorded ? taken : amountOf(it);
    const before = v ? v.stock_qty : p.stock_qty;
    const after = Math.max(0, round(before + dir * amount));
    if (v) {
      v.stock_qty = after;
      p.stock_qty = round(vs.reduce((s, x) => s + x.stock_qty, 0));
    } else p.stock_qty = after;
    d.stock_movements.push({
      id: randomUUID(),
      product_id: p.id,
      product_name: p.name,
      variant_id: v?.id ?? null,
      label: v ? variantLabel(v) : null,
      change: round(after - before),
      stock_after: after,
      reason,
      note,
      order_item_id: it.id,
      actor_email: null,
      created_at: new Date().toISOString(),
    });
  }
}

/** Closes orders nobody paid for. */
export function expireUnpaid(d: DevData) {
  const before = new Date(Date.now() - EXPIRE_MS).toISOString();
  for (const o of d.orders)
    if (o.status === "pending_payment" && o.created_at < before) {
      o.status = "cancelled";
      o.admin_notes = [o.admin_notes, "Closed automatically: not paid within 24 hours."].filter(Boolean).join("\n");
    }
}
