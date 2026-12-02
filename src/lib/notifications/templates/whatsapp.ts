import "server-only";
import { formatINR } from "@/lib/format";
import type { OrderWithItems } from "@/types";

/**
 * WhatsApp messages. The words live at Meta as approved templates; this file only fills in {{1}}, {{2}}…
 * The texts to submit are in docs/WHATSAPP_TEMPLATES.md and must keep the same names and number of variables.
 */
export type WhatsAppMessage = { kind: "template"; template: string; params: string[]; buttons?: string[] } | { kind: "text"; text: string };

/** Meta refuses new lines, tabs, runs of spaces and empty values in variables. */
export const param = (s: string | null | undefined, max = 250) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, max) || "-";
const t = (template: string, params: (string | null | undefined)[], buttons?: string[]): WhatsAppMessage => ({ kind: "template", template, params: params.map((p) => param(p, 600)), buttons });
const name = (o: OrderWithItems) => param(o.shipping_address.full_name.split(" ")[0], 60);

export const COD_YES = "COD_YES:";
export const COD_NO = "COD_NO:";

export const wa = {
  orderPaid: (o: OrderWithItems, link: string) => t("amaris_order_confirmed", [name(o), o.order_number, formatINR(o.total), link]),
  codConfirm: (o: OrderWithItems) => t("amaris_cod_confirm", [name(o), o.order_number, formatINR(o.total)], [COD_YES + o.id, COD_NO + o.id]),
  paymentFailed: (o: OrderWithItems, link: string) => t("amaris_payment_failed", [name(o), o.order_number, formatINR(o.total), link]),
  shipped: (o: OrderWithItems, link: string) => t("amaris_order_shipped", [name(o), o.order_number, o.carrier ?? "India Post", o.consignment_number, link]),
  outForDelivery: (o: OrderWithItems) => t("amaris_out_for_delivery", [name(o), o.order_number, o.payment_method === "cod" ? `Please keep ${formatINR(o.total)} ready.` : "Your order is already paid."]),
  delivered: (o: OrderWithItems, link: string) => t("amaris_order_delivered", [name(o), o.order_number, link]),
  cancelled: (o: OrderWithItems, note: string) => t("amaris_order_cancelled", [name(o), o.order_number, note]),
  refunded: (o: OrderWithItems, amount: string) => t("amaris_order_refunded", [name(o), o.order_number, amount]),
  cart: (firstName: string, items: string, link: string) => t("amaris_cart_reminder", [param(firstName, 60), param(items, 120), link]),
  adminOrder: (orderNumber: string, customer: string, total: string, payment: string, link: string) => t("amaris_admin_new_order", [orderNumber, customer, total, payment, link]),
};
