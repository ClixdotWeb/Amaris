import "server-only";
import { report } from "@/lib/monitoring";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { channelProblem } from "./config";
import { buildMessage } from "./messages";
import { indianPhone } from "./phone";
import { planOrder } from "./plan";
import { emailRetrySafe, sendEmail } from "./providers/email";
import { sendWhatsApp } from "./providers/whatsapp";
import { notifyStore } from "./store";
import type { Channel, NewNotification, Notification, SendResult } from "./types";

/** Sends the queue in the background: the first try at once, then up to 3 more. */
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000];
const TICK_MS = 20_000;
const SWEEP_MS = 5 * 60_000;
export const CART_AFTER_MS = 60 * 60_000;
const CART_MAX_AGE_MS = 24 * 60 * 60_000;

type State = { running: boolean; again: boolean; started?: boolean; lastSweep: number; lastCleanup: number };
const g = globalThis as unknown as { __amarisNotify?: State };
const state = (g.__amarisNotify ??= { running: false, again: false, lastSweep: 0, lastCleanup: 0 });

async function finish(n: Notification, r: SendResult) {
  if (r.ok) return notifyStore.update(n.id, { status: "sent", error: null, provider_id: r.id, sent_at: new Date().toISOString() });
  console.error(`[notify] ${n.event} by ${n.channel} failed (try ${n.attempts}):`, r.error);
  const wait = RETRY_DELAYS_MS[n.attempts - 1];
  if (r.retry && wait !== undefined) return notifyStore.update(n.id, { status: "queued", error: r.error, not_before: new Date(Date.now() + wait).toISOString() });
  void report("error", "A message could not be sent", { event: n.event, channel: n.channel, attempts: n.attempts, error: r.error ?? "" });
  return notifyStore.update(n.id, { status: "failed", error: r.error });
}

async function deliver(n: Notification): Promise<void> {
  const skip = (reason: string) => notifyStore.update(n.id, { status: "skipped", error: reason });
  let result: SendResult;
  try {
    const problem = channelProblem(n.channel);
    if (problem) return await skip(problem);
    if (n.channel === "whatsapp" && n.audience === "customer" && (await notifyStore.isOptedOut(n.recipient))) return await skip("The customer replied STOP.");
    const built = await buildMessage(n);
    if ("skip" in built) return await skip(built.skip);
    result = "email" in built ? await sendEmail({ ...built.email, to: n.recipient, idempotencyKey: n.id }) : await sendWhatsApp(n.recipient, built.whatsapp);
  } catch (e) {
    // Nothing was sent: the providers never throw, so this is e.g. the database being away
    result = { ok: false, error: e instanceof Error ? e.message.slice(0, 500) : "error", retry: true };
  }
  // If saving the result fails, the message stays "sending" and recoverStale() decides
  await finish(n, result).catch((e) => console.error("[notify] could not save the result:", e instanceof Error ? e.message : e));
}

/** Sends everything that is due. A call while it is running makes it look once more. */
export async function processQueue(): Promise<void> {
  if (state.running) {
    state.again = true;
    return;
  }
  state.running = true;
  try {
    do {
      state.again = false;
      for (;;) {
        const batch = await notifyStore.claim(4);
        if (!batch.length) break;
        await Promise.all(batch.map(deliver));
      }
    } while (state.again);
  } catch (e) {
    console.error("[notify] queue:", e instanceof Error ? e.message : e);
  } finally {
    state.running = false;
  }
}

/** A restart can stop a message half-way. Resend knows copies apart, so those are tried again; others are left to the shop. */
export async function recoverStale() {
  for (const n of await notifyStore.stale()) {
    if (n.channel === "email" && emailRetrySafe() && n.attempts <= RETRY_DELAYS_MS.length)
      await notifyStore.update(n.id, { status: "queued", error: "Interrupted; trying again.", not_before: new Date().toISOString() });
    else await notifyStore.update(n.id, { status: "failed", error: "Interrupted while sending; it may have been sent." });
  }
}

/** Queues messages that were missed (the server stopped right after an order was saved). */
export async function sweepOrders() {
  const since = new Date(Date.now() - 2 * 3_600_000).toISOString();
  for (const o of await db.orders.withEventsSince(since)) await notifyStore.add(await planOrder(o, since));
}

/** Carts left alone for an hour get one reminder. */
export async function remindCarts() {
  const now = Date.now();
  const due = await notifyStore.dueCarts(new Date(now - CART_AFTER_MS).toISOString(), new Date(now - CART_MAX_AGE_MS).toISOString());
  for (const c of due) {
    if (!(await notifyStore.markReminded(c))) continue;
    const base = { event: "abandoned_cart" as const, audience: "customer" as const, data: { cartId: c.id } };
    const rows: NewNotification[] = [];
    if (c.email) rows.push({ ...base, key: `abandoned_cart:${c.id}:email:customer`, channel: "email", recipient: c.email, skip: channelProblem("email") });
    const phone = indianPhone(c.phone);
    if (phone && c.whatsapp_consent) rows.push({ ...base, key: `abandoned_cart:${c.id}:whatsapp:customer`, channel: "whatsapp", recipient: phone, skip: channelProblem("whatsapp") });
    await notifyStore.add(rows);
  }
}

async function tick() {
  const step = async (name: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      console.error(`[notify] ${name}:`, e instanceof Error ? e.message : e);
    }
  };
  await step("recover", recoverStale);
  if (Date.now() - state.lastSweep > SWEEP_MS) {
    state.lastSweep = Date.now();
    await step("sweep", sweepOrders);
    await step("cart reminders", remindCarts);
  }
  if (Date.now() - state.lastCleanup > 86_400_000) {
    state.lastCleanup = Date.now();
    await step("cleanup", () => notifyStore.cleanup());
  }
  await processQueue();
}

/** Started once per server (src/instrumentation.ts). */
export function startWorker() {
  if (state.started) return;
  state.started = true;
  const loop = () => {
    setTimeout(() => void tick().finally(loop), TICK_MS).unref();
  };
  loop();
}

/** "Send test notification": sent now, and kept in the log like any other message. */
export async function sendTest(channel: Channel, recipient: string): Promise<{ ok: boolean; error?: string }> {
  const problem = channelProblem(channel);
  if (problem) return { ok: false, error: problem };
  const key = `test:${randomUUID()}:${channel}:admin`;
  await notifyStore.add([{ key, event: "test", channel, audience: "admin", recipient }]);
  for (let i = 0; i < 40; i++) {
    await processQueue();
    const n = (await notifyStore.list({ pageSize: 50 })).rows.find((x) => x.key === key);
    if (n && n.status !== "queued" && n.status !== "sending") return n.status === "failed" || n.status === "skipped" ? { ok: false, error: n.error ?? "Failed" } : { ok: true };
    if (n?.status === "queued" && n.attempts > 0) return { ok: false, error: `${n.error ?? "Failed"} (it will be tried again)` };
    await new Promise((r) => setTimeout(r, 500));
  }
  return { ok: false, error: "Still sending. Look at the list in a minute." };
}
