import "server-only";
import { db } from "@/lib/db";
import { rateLimit } from "@/lib/admin/rateLimit";
import { report } from "@/lib/monitoring";
import { notify } from "./index";
import { indianPhone } from "./phone";
import { notifyStore } from "./store";
import { COD_NO, COD_YES } from "./templates/whatsapp";
import type { NotificationStatus } from "./types";

/* What WhatsApp tells us: delivery reports, and the customers' replies. */
type Status = { id?: string; status?: string; errors?: { code?: number; title?: string; error_data?: { details?: string } }[] };
type Message = {
  id?: string;
  from?: string;
  type?: string;
  text?: { body?: string };
  button?: { payload?: string; text?: string };
  interactive?: { button_reply?: { id?: string; title?: string } };
  context?: { id?: string };
};
export type WebhookBody = { entry?: { changes?: { field?: string; value?: { metadata?: { phone_number_id?: string }; statuses?: Status[]; messages?: Message[] } }[] }[] };

const RANK: Partial<Record<NotificationStatus, number>> = { sent: 1, delivered: 2, read: 3 };

async function deliveryReport(s: Status) {
  if (!s.id || !s.status) return;
  const n = await notifyStore.byProviderId(s.id);
  if (!n || !(n.status in RANK)) return;
  if (s.status === "failed") {
    const e = s.errors?.[0];
    if (n.status === "sent") {
      await notifyStore.update(n.id, { status: "failed", error: `WhatsApp ${e?.code ?? ""}: ${e?.error_data?.details ?? e?.title ?? "not delivered"}`.slice(0, 500) });
      void report("error", "A WhatsApp message was not delivered", { event: n.event, code: String(e?.code ?? ""), reason: String(e?.title ?? "") });
    }
    return;
  }
  // Reports can come late or out of order: never go backwards
  const to = s.status as NotificationStatus;
  if ((RANK[to] ?? 0) > RANK[n.status]!) await notifyStore.update(n.id, { status: to });
}

const YES = /^(yes|confirm|confirmed|ok|okay)[.! ]*$/i;
const NO = /^(no|cancel)[.! ]*$/i;

/** The order a YES / NO is about: the button pressed, the message replied to, or the only one waiting. Only ever this phone's own order. */
async function orderFor(msg: Message, payload: string, phone: string) {
  let id = payload ? payload.slice(payload.indexOf(":") + 1) : null;
  if (!id && msg.context?.id) id = (await notifyStore.byProviderId(msg.context.id))?.order_id ?? null;
  if (!id) {
    const waiting = await db.shop.codPendingByPhone(phone);
    if (waiting.length === 1) id = waiting[0].id;
  }
  const order = id ? await db.orders.get(id) : null;
  return order && order.payment_method === "cod" && indianPhone(order.phone) === phone ? order : null;
}

async function incoming(msg: Message) {
  const phone = indianPhone(`+${(msg.from ?? "").replace(/^\+/, "")}`);
  const payload = msg.button?.payload ?? msg.interactive?.button_reply?.id ?? "";
  const text = (msg.text?.body ?? msg.button?.text ?? msg.interactive?.button_reply?.title ?? "").trim().slice(0, 1000);

  if (phone && /^(stop|unsubscribe)[.! ]*$/i.test(text)) return notifyStore.optOut(phone);
  if (phone && /^start[.! ]*$/i.test(text)) return notifyStore.optIn(phone);

  const cod = payload.startsWith(COD_YES) || payload.startsWith(COD_NO);
  const yes = cod ? payload.startsWith(COD_YES) : YES.test(text);
  if (phone && (yes || cod || NO.test(text))) {
    const order = await orderFor(msg, cod ? payload : "", phone);
    if (order) {
      const r = await db.shop.codReply(order.id, yes);
      if (r.status === "not_found") return;
      if (r.status === "too_late" || (r.status === "already" && (r.order.cod_confirmation === "confirmed") !== yes))
        // Once for YES and once for NO, however often it is sent
        notify.shop(
          `cod:${order.id}:${yes}`,
          `${order.order_number}: the customer replied ${yes ? "YES" : "NO"}`,
          `The order is already "${r.order.status}" (cash on delivery: ${r.order.cod_confirmation}), so nothing was changed. Please decide and contact the customer (${order.phone}).`,
          order.id,
        );
      return notify.order(order.id);
    }
  }
  // Anything else would be seen by nobody (this number has no inbox), so it is passed on to the shop
  if (!rateLimit("whatsapp-forward", 60, 3600).ok || !rateLimit(`whatsapp-forward:${msg.from}`, 10, 3600).ok) return;
  notify.shop(`wa:${msg.id}`, `WhatsApp message from ${phone ?? msg.from ?? "unknown"}`, text || `(${msg.type ?? "message"}: open it in Meta's WhatsApp Manager)`);
}

/** Meta may send the same report again; every step above can be repeated safely. */
export async function handleWebhook(body: WebhookBody, phoneNumberId: string) {
  for (const entry of body.entry ?? [])
    for (const ch of entry.changes ?? []) {
      if (ch.field !== "messages" || ch.value?.metadata?.phone_number_id !== phoneNumberId) continue;
      for (const s of ch.value?.statuses ?? []) await deliveryReport(s);
      for (const msg of ch.value?.messages ?? []) await incoming(msg);
    }
}
