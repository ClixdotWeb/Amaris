import "server-only";
import { site } from "@/config/site";
import { INDIA_POST_TRACKING_URL } from "@/config/shop";
import { db } from "@/lib/db";
import { formatINR } from "@/lib/format";
import { cartKey, createResetToken, createVerifyToken, orderKey, stopKey } from "@/lib/customer/tokens";
import type { OrderWithItems } from "@/types";
import { invoicePdf } from "./invoicePdf";
import type { EmailMessage } from "./providers/email";
import { notifyStore } from "./store";
import * as m from "./templates/email";
import { wa, type WhatsAppMessage } from "./templates/whatsapp";
import type { Notification } from "./types";
import { gatewayOf, paymentRefOf } from "@/lib/paymentRef";

/*
 * Builds a queued message just before it is sent, from the latest data. Links with keys are made here, never stored.
 * A message that no longer makes sense (the order was paid meanwhile…) returns the reason instead.
 */
export type Built = { email: Omit<EmailMessage, "idempotencyKey" | "to"> } | { whatsapp: WhatsAppMessage } | { skip: string };

const invoiceUrl = (id: string) => `${site.url}/order/invoice/${id}?key=${orderKey(id)}`;
const orderUrl = (id: string) => `${site.url}/order/success/${id}?key=${orderKey(id)}`;
const payUrl = (id: string) => `${site.url}/checkout/pay/${id}?key=${orderKey(id)}`;
const cartUrl = (id: string) => `${site.url}/cart?restore=${id}.${cartKey(id)}`;
const stopUrl = (address: string) => `${site.url}/reminders?a=${encodeURIComponent(address)}&k=${stopKey(address)}`;
const trackUrl = (o: OrderWithItems) => `${site.url}/track-order?order=${o.order_number}`;
const adminUrl = (id: string) => `${site.url}/admin/orders/${id}`;

const first = (full: string) => full.trim().split(/\s+/)[0] || "there";
const mail = (c: m.EmailContent, extra: Partial<EmailMessage> = {}): Built => ({ email: { ...c, replyTo: site.emails[0], ...extra } });
/** To the shop: replies go to the customer. */
const toShop = (c: m.EmailContent, replyTo?: string): Built => ({ email: { ...c, replyTo } });

async function reviewLinks(o: OrderWithItems) {
  const ids = [...new Set(o.items.map((i) => i.product_id).filter((x): x is string => !!x))];
  return (await db.shop.productsByIds(ids)).map((p) => ({ label: p.name, url: `${site.url}/product/${p.slug}#reviews` }));
}

/** No longer true by the time it is sent? */
function outdated(n: Notification, o: OrderWithItems): string | null {
  const s = o.status;
  switch (n.event) {
    case "order_paid":
    case "order_cod":
    case "cod_confirmed":
      // The shop still hears about a new order
      return n.audience === "customer" && (s === "cancelled" || s === "refunded") ? `The order is ${s}.` : null;
    case "payment_failed":
      return s !== "pending_payment" ? "The order was paid or closed meanwhile." : null;
    case "shipped":
      if (s !== "dispatched" && s !== "delivered") return `The order is ${s}.`;
      return n.key.startsWith(`shipped:${o.consignment_number}:`) ? null : "The consignment number was corrected.";
    case "out_for_delivery":
      return s !== "dispatched" ? `The order is ${s}.` : null;
    case "delivered":
      return s !== "delivered" ? `The order is ${s}.` : null;
    default:
      return null;
  }
}

function adminOrderMessage(n: Notification, o: OrderWithItems): Built {
  const cod = o.payment_method === "cod";
  const num = o.order_number;
  const name = o.shipping_address.full_name;
  if (n.channel === "whatsapp") return { whatsapp: wa.adminOrder(num, name, formatINR(o.total), cod ? "Cash on delivery" : "Paid online", adminUrl(o.id)) };
  const title =
    n.event === "cancelled" ? `Order ${num} cancelled` : n.event === "refunded" ? `Order ${num} refunded` : `New order ${num}${cod ? " (cash on delivery)" : ""}`;
  return toShop(
    m.email(title, title, [
      m.p(`${name} · ${o.phone} · ${o.email}`),
      n.event === "cancelled" && !cod && paymentRefOf(o) ? m.p(`Paid online: refund it in the ${gatewayOf(o)} dashboard (${paymentRefOf(o)}).`) : null,
      o.customer_notes ? m.p(`Customer's note: ${o.customer_notes}`) : null,
      m.button("Open the order", adminUrl(o.id)),
      m.orderBlock(o),
    ]),
    o.email,
  );
}

async function customerWhatsApp(n: Notification, o: OrderWithItems): Promise<Built> {
  const cod = o.payment_method === "cod";
  switch (n.event) {
    case "order_paid":
      return { whatsapp: wa.orderPaid(o, orderUrl(o.id)) };
    case "order_cod":
      return { whatsapp: wa.codConfirm(o) };
    case "cod_confirmed":
      // Free text: allowed because the customer has just written to us
      return { whatsapp: { kind: "text", text: `Thank you. Your order ${o.order_number} is confirmed. Please keep ${formatINR(o.total)} ready when it is delivered.` } };
    case "payment_failed":
      return { whatsapp: wa.paymentFailed(o, payUrl(o.id)) };
    case "shipped":
      return { whatsapp: wa.shipped(o, trackUrl(o)) };
    case "out_for_delivery":
      return { whatsapp: wa.outForDelivery(o) };
    case "delivered":
      return { whatsapp: wa.delivered(o, (await reviewLinks(o))[0]?.url ?? site.url) };
    case "cancelled":
      return { whatsapp: wa.cancelled(o, cod ? "There is nothing to pay." : "Your refund will go to the account you paid from.") };
    case "refunded":
      return { whatsapp: wa.refunded(o, cod ? "Our team will contact you about the amount." : "The amount goes to the account you paid from, usually within 5 to 7 working days.") };
    default:
      return { skip: "No WhatsApp message for this." };
  }
}

async function customerEmail(n: Notification, o: OrderWithItems): Promise<Built> {
  const cod = o.payment_method === "cod";
  const num = o.order_number;
  const hi = m.p(`Hi ${first(o.shipping_address.full_name)},`);
  switch (n.event) {
    case "order_paid": {
      const pdf = await invoicePdf(o).catch((e) => {
        console.error("[notify] invoice", num, e);
        return null;
      });
      return mail(
        m.email(`Order confirmed: ${num}`, "Thank you for your order", [
          hi,
          m.p(`We have received your payment for order ${num}.${pdf ? " Your invoice is attached." : ""} We will write again when it is sent.`),
          m.orderBlock(o),
          m.button("View your order", orderUrl(o.id)),
          pdf ? null : m.links([{ label: "Invoice", url: invoiceUrl(o.id) }]),
        ]),
        pdf ? { attachments: [{ filename: `Amaris-invoice-${num}.pdf`, content: pdf, contentType: "application/pdf" }] } : {},
      );
    }
    case "order_cod":
      return mail(
        m.email(`Order received: ${num}`, "Thank you for your order", [
          hi,
          m.p(`We have your cash on delivery order ${num}. Please keep ${formatINR(o.total)} ready when it is delivered.`),
          m.orderBlock(o),
          m.button("View your order", orderUrl(o.id)),
          m.links([{ label: "Invoice", url: invoiceUrl(o.id) }]),
        ]),
      );
    case "payment_failed":
      return mail(
        m.email(`Your payment didn't go through: ${num}`, "Your payment didn't go through", [
          hi,
          m.p(`The payment for order ${num} (${formatINR(o.total)}) was not completed. You can try again with the button below. The link works for 24 hours from when you ordered, while the items are in stock.`),
          m.button("Try the payment again", payUrl(o.id)),
          m.small("If money was taken from your account, please contact us before paying again."),
          m.orderBlock(o),
        ]),
      );
    case "shipped":
      return mail(
        m.email(`Your order is on its way: ${num}`, "Your order is on its way", [
          hi,
          m.p(`Order ${num} has been sent by ${o.carrier ?? "India Post"}.\nConsignment number: ${o.consignment_number}`),
          m.button("Track your order", trackUrl(o)),
          o.is_international ? null : m.small(`On India Post (${INDIA_POST_TRACKING_URL}): enter the consignment number and the captcha code, then Search.`),
          m.orderBlock(o),
        ]),
      );
    case "delivered": {
      const links = await reviewLinks(o);
      return mail(
        m.email(`Delivered: ${num}`, "Thank you for shopping with us", [
          hi,
          m.p(`Order ${num} has been delivered. We hope you love it.`),
          links.length ? m.p("Could you spare a minute for a review? It helps other customers.") : null,
          links.length ? m.links(links) : null,
          m.small("Damaged or wrong item? Please tell us within 24 hours of delivery, with the unboxing video."),
          m.orderBlock(o),
        ]),
      );
    }
    case "cancelled":
      return mail(
        m.email(`Order cancelled: ${num}`, "Your order was cancelled", [
          hi,
          m.p(`Order ${num} has been cancelled.${cod ? " There is nothing to pay." : " Your refund will go to the account you paid from."}`),
          m.orderBlock(o),
        ]),
      );
    case "refunded":
      return mail(
        m.email(`Refund for ${num}`, "Your refund", [
          hi,
          m.p(`Order ${num} is marked as refunded. ${cod ? "Our team will contact you about the amount." : "The amount goes to the account you paid from, usually within 5 to 7 working days."}`),
          m.orderBlock(o),
        ]),
      );
    default:
      return { skip: "No email for this." };
  }
}

function orderMessage(n: Notification, o: OrderWithItems): Built | Promise<Built> {
  const old = outdated(n, o);
  if (old) return { skip: old };
  if (n.audience === "admin") return adminOrderMessage(n, o);
  return n.channel === "whatsapp" ? customerWhatsApp(n, o) : customerEmail(n, o);
}

async function cartMessage(n: Notification): Promise<Built> {
  const cart = n.data.cartId ? await notifyStore.getCart(n.data.cartId) : null;
  if (!cart || cart.done_at || !cart.items.length) return { skip: "The cart was ordered or emptied." };
  if (await notifyStore.isOptedOut(n.recipient)) return { skip: "This person asked for no reminders." };
  const account = cart.customer_id ? await db.accounts.byId(cart.customer_id) : null;
  if (account?.is_blocked) return { skip: "Blocked customer." };
  const recent = await db.orders.withEventsSince(cart.created_at);
  const mine = recent.filter((o) => o.cart_id === cart.id || (cart.customer_id && o.by_account && o.user_id === cart.customer_id) || (cart.email && o.email === cart.email));
  if (mine.some((o) => o.status !== "pending_payment")) return { skip: "The customer has ordered." };
  if (mine.some((o) => o.events?.some((e) => e.type === "payment_failed"))) return { skip: "A payment link was already sent." };
  const products = new Map((await db.shop.productsByIds(cart.items.map((i) => i.productId))).map((p) => [p.id, p]));
  const lines = cart.items.flatMap((i) => {
    const p = products.get(i.productId);
    return p ? [`${p.name}${i.quantity > 1 ? ` × ${i.quantity}` : ""}`] : [];
  });
  if (!lines.length) return { skip: "The items are no longer sold." };
  const who = account ? first(account.full_name) : "there";
  if (n.channel === "whatsapp") return { whatsapp: wa.cart(who, lines.length > 1 ? `${lines[0]} and ${lines.length - 1} more` : lines[0], cartUrl(cart.id)) };
  return mail(
    m.email("You left something in your cart", "Still thinking about it?", [
      m.p(`Hi ${who}, these are waiting in your cart:`),
      m.list(lines),
      m.button("Open your cart", cartUrl(cart.id)),
      m.small("We don't hold stock for carts, so an item can sell out."),
      m.links([{ label: "Don't send me cart reminders", url: stopUrl(n.recipient) }]),
    ]),
    { headers: { "List-Unsubscribe": `<${stopUrl(n.recipient)}>` } },
  );
}

export async function buildMessage(n: Notification): Promise<Built> {
  switch (n.event) {
    case "signup": {
      const a = n.data.customerId ? await db.accounts.byId(n.data.customerId) : null;
      if (!a || a.is_blocked) return { skip: "The account is closed." };
      return mail(
        m.email(`Welcome to ${site.name}`, `Welcome to ${site.name}`, [
          // No name from the form: whoever typed this address may not be its owner
          m.p(`Your account at ${site.name} is ready.`),
          ...(a.email_verified_at
            ? []
            : [
                m.p("Please confirm your email. It also shows earlier orders placed with this address."),
                m.button("Confirm your email", `${site.url}/account/verify?token=${createVerifyToken(a.id, a.email)}`),
                m.small("Open the link while signed in. It works for 7 days. If you didn't make this account, ignore this email."),
              ]),
        ]),
      );
    }
    case "password_reset": {
      const a = n.data.customerId ? await db.accounts.byId(n.data.customerId) : null;
      if (!a?.password_hash || a.is_blocked) return { skip: "The account is closed." };
      return mail(
        m.email("Set a new password", "Set a new password", [
          m.p("Use the button below to choose a new password. It works for 1 hour."),
          m.button("Set a new password", `${site.url}/reset-password?token=${createResetToken(a.id, a.password_hash)}`),
          m.small("If you didn't ask for this, ignore this email. Your password stays the same."),
        ]),
      );
    }
    case "abandoned_cart":
      return cartMessage(n);
    case "low_stock":
      return toShop(m.email("Low stock", "Running low", [m.list(n.data.lines ?? []), m.button("Open inventory", `${site.url}/admin/inventory?stock=low`)]));
    case "shop_notice":
      return toShop(
        m.email(n.data.subject ?? "Shop alert", n.data.subject ?? "Shop alert", [m.p(n.data.text ?? ""), n.order_id ? m.button("Open the order", adminUrl(n.order_id)) : null]),
      );
    case "test":
      if (n.channel === "whatsapp") return { whatsapp: wa.adminOrder("TEST", "Test customer", formatINR(100), "Test message", `${site.url}/admin`) };
      return toShop(m.email("Test email", "Email is working", [m.p(`This is a test message from ${site.name}.`)]));
    default: {
      const o = n.order_id ? await db.orders.get(n.order_id) : null;
      return o ? orderMessage(n, o) : { skip: "The order no longer exists." };
    }
  }
}
