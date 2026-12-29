"use server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin/guard";
import { logActivity } from "@/lib/admin/activity";
import { db } from "@/lib/db";
import { notify } from "@/lib/notifications";
import { channelProblem } from "@/lib/notifications/config";
import { notifyStore } from "@/lib/notifications/store";
import { processQueue } from "@/lib/notifications/worker";
import { DISPATCHABLE_STATUSES, canTransition, shouldRestock } from "@/lib/admin/orderStatus";
import { ORDER_STATUS_LABELS } from "@/components/account/OrderStatusLabel";
import type { OrderStatus } from "@/types";
import { gatewayOf, paymentRefOf } from "@/lib/paymentRef";

export type OrderActionState = { error?: string; ok?: string } | undefined;

const dispatchSchema = z.object({
  id: z.string().uuid(),
  consignment_number: z.string().trim().min(4, "Enter the consignment number.").max(40).transform((s) => s.toUpperCase()),
  carrier: z.string().trim().max(60).optional(),
});

/** Enter the India Post consignment number, mark dispatched, email the customer. */
export async function markDispatched(_: OrderActionState, form: FormData): Promise<OrderActionState> {
  const me = await requireAdmin();
  const parsed = dispatchSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the details." };
  const { id, consignment_number, carrier } = parsed.data;

  const order = await db.orders.get(id);
  if (!order) return { error: "Order not found." };
  if (!DISPATCHABLE_STATUSES.includes(order.status))
    return { error: `An order that is “${ORDER_STATUS_LABELS[order.status]}” can't be dispatched.` };

  const patch = {
    status: "dispatched" as const,
    consignment_number,
    carrier: carrier || "India Post",
    dispatched_at: order.dispatched_at ?? new Date().toISOString(),
  };
  const updated = await db.orders.update(id, patch, { expectStatus: order.status });
  if (!updated) return { error: "This order was changed by someone else a moment ago. Reload the page and try again." };
  notify.order(id);
  await logActivity(me, {
    action: "order.dispatch",
    entity_type: "order",
    entity_id: id,
    summary: `Dispatched ${order.order_number} (${patch.carrier} ${consignment_number})`,
    diff: { status: [order.status, "dispatched"], consignment_number: [order.consignment_number, consignment_number] },
  });
  const problem = channelProblem("email");
  return { ok: problem ? `Marked as dispatched. ${problem} Please tell the customer the consignment number.` : "Marked as dispatched. The customer is being told." };
}

const statusSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(Object.keys(ORDER_STATUS_LABELS) as [OrderStatus, ...OrderStatus[]]),
  admin_notes: z.string().max(2000).optional(),
});

/** Change status (only allowed moves) and save internal notes. Puts stock back on cancel / early refund. */
export async function updateOrderStatus(_: OrderActionState, form: FormData): Promise<OrderActionState> {
  const me = await requireAdmin();
  const parsed = statusSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: "Choose a valid status." };
  const { id, status } = parsed.data;
  // Forms without a notes box (e.g. "Mark packed" on the Dispatch page) leave the notes as they are
  const notesGiven = form.has("admin_notes");

  const order = await db.orders.get(id);
  if (!order) return { error: "Order not found." };
  const admin_notes = notesGiven ? parsed.data.admin_notes?.trim() || null : (order.admin_notes ?? null);
  if (!canTransition(order.status, status))
    return { error: `Can't change “${ORDER_STATUS_LABELS[order.status]}” to “${ORDER_STATUS_LABELS[status]}”.` };
  if (status === "dispatched" && order.status !== "dispatched")
    return { error: "Use the Dispatch form so the consignment number is saved and the customer is emailed." };

  // Saved only if the order is still in the status this check saw (another admin may have changed it meanwhile)
  if (!(await db.orders.update(id, { status, admin_notes }, { expectStatus: order.status }))) return { error: "This order was changed by someone else a moment ago. Reload the page and try again." };
  if (order.status !== status) notify.order(id);
  const restocked = shouldRestock(order.status, status) ? await db.orders.restoreStock(id) : false;

  const diff: Record<string, [unknown, unknown]> = {};
  if (order.status !== status) diff.status = [order.status, status];
  if ((order.admin_notes ?? null) !== admin_notes) diff.notes = [order.admin_notes, admin_notes];
  if (Object.keys(diff).length)
    await logActivity(me, {
      action: order.status !== status ? "order.status" : "order.notes",
      entity_type: "order",
      entity_id: id,
      summary:
        order.status !== status
          ? `${order.order_number}: ${ORDER_STATUS_LABELS[order.status]} → ${ORDER_STATUS_LABELS[status]}${restocked ? " (stock added back)" : ""}`
          : `${order.order_number}: notes updated`,
      diff,
    });

  // Money is never sent back automatically
  const refund =
    (status === "refunded" || status === "cancelled") && order.status !== status && order.status !== "pending_payment" && order.payment_method !== "cod"
      ? ` Refund the payment in the ${gatewayOf(order)} dashboard (${paymentRefOf(order) ?? "see the order"}).`
      : "";
  return { ok: (restocked ? "Saved. The items were added back to stock." : "Saved.") + refund };
}

const idSchema = z.string().uuid();

/** India Post is delivering it today: the customer is told on WhatsApp. */
export async function markOutForDelivery(_: OrderActionState, form: FormData): Promise<OrderActionState> {
  const me = await requireAdmin();
  const id = idSchema.safeParse(form.get("id"));
  const order = id.success ? await db.orders.get(id.data) : null;
  if (!order) return { error: "Order not found." };
  if (order.status !== "dispatched") return { error: "Only a dispatched order can be out for delivery." };
  if (order.out_for_delivery_at) return { error: "It is already marked." };
  if (!(await db.orders.update(order.id, { out_for_delivery_at: new Date().toISOString() }, { expectStatus: "dispatched" }))) return { error: "This order was changed by someone else a moment ago. Reload the page and try again." };
  notify.order(order.id);
  await logActivity(me, { action: "order.out_for_delivery", entity_type: "order", entity_id: order.id, summary: `${order.order_number}: out for delivery` });
  return { ok: "Marked as out for delivery." };
}

/** The shop asked by phone: cash on delivery confirmed. (To cancel, change the status.) */
export async function confirmCod(_: OrderActionState, form: FormData): Promise<OrderActionState> {
  const me = await requireAdmin();
  const id = idSchema.safeParse(form.get("id"));
  const r = id.success ? await db.shop.codReply(id.data, true) : { status: "not_found" as const };
  if (r.status !== "confirmed") return { error: "This order isn't waiting for a confirmation." };
  await logActivity(me, { action: "order.cod_confirm", entity_type: "order", entity_id: r.order.id, summary: `${r.order.order_number}: cash on delivery confirmed by the shop` });
  return { ok: "Marked as confirmed." };
}

/** A failed message goes back in the queue. */
export async function resendNotification(_: OrderActionState, form: FormData): Promise<OrderActionState> {
  await requireAdmin();
  const id = idSchema.safeParse(form.get("id"));
  if (!id.success || !(await notifyStore.requeue(id.data))) return { error: "Only a failed message can be sent again." };
  await processQueue();
  const n = await notifyStore.get(id.data);
  return n && ["sent", "delivered", "read"].includes(n.status) ? { ok: "Sent." } : n?.status === "failed" || n?.status === "skipped" ? { error: n.error ?? "It failed again." } : { ok: "It is being sent." };
}
