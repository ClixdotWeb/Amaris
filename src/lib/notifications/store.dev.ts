import "server-only";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Notification, NotifyStore, SavedCart } from "./types";

/** Local development: the queue and saved carts in .data/notifications.json. */
type Data = { rows: Notification[]; carts: SavedCart[]; optouts: string[] };
const FILE = path.join(process.cwd(), ".data", "notifications.json");

function read(): Data {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8")) as Data;
  } catch {
    return { rows: [], carts: [], optouts: [] };
  }
}
/** Synchronous, so two changes can't interleave. */
function change<T>(fn: (d: Data) => T): T {
  if (process.env.NODE_ENV === "production" && process.env.LOCAL_PREVIEW !== "1") throw new Error("The development queue can't be used in production.");
  const d = read();
  const out = fn(d);
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(d));
  return out;
}
const now = () => new Date().toISOString();
const WEEK = 7 * 86_400_000;

export const devNotifyStore: NotifyStore = {
  async add(rows) {
    if (!rows.length) return 0;
    const have = new Set(read().rows.map((r) => r.key));
    if (rows.every((r) => have.has(r.key))) return 0;
    return change((d) => {
      const keys = new Set(d.rows.map((r) => r.key));
      let n = 0;
      for (const { skip, not_before, order_id, data, ...r } of rows) {
        if (keys.has(r.key)) continue;
        keys.add(r.key);
        n++;
        d.rows.push({
          ...r, id: randomUUID(), order_id: order_id ?? null, data: data ?? {}, status: skip ? "skipped" : "queued", attempts: 0, error: skip ?? null,
          provider_id: null, not_before: not_before ?? now(), locked_until: null, created_at: now(), updated_at: now(), sent_at: null,
        });
      }
      return n;
    });
  },
  async claim(limit) {
    const t = now();
    if (!read().rows.some((r) => r.status === "queued" && r.not_before <= t)) return [];
    return change((d) => {
      const due = d.rows.filter((r) => r.status === "queued" && r.not_before <= t).slice(0, limit);
      for (const r of due) Object.assign(r, { status: "sending", attempts: r.attempts + 1, locked_until: new Date(Date.now() + 120_000).toISOString(), updated_at: t });
      return structuredClone(due);
    });
  },
  async stale() {
    const t = now();
    return read().rows.filter((r) => r.status === "sending" && (r.locked_until ?? "") < t);
  },
  async update(id, patch) {
    change((d) => {
      const r = d.rows.find((x) => x.id === id);
      if (r) Object.assign(r, patch, { updated_at: now() });
    });
  },
  async get(id) {
    return read().rows.find((r) => r.id === id) ?? null;
  },
  async byProviderId(pid) {
    return read().rows.find((r) => r.provider_id === pid) ?? null;
  },
  async forOrder(orderId) {
    return read().rows.filter((r) => r.order_id === orderId).reverse();
  },
  async list(f) {
    const all = read().rows.filter((r) => !f.status || r.status === f.status).reverse();
    const page = Math.max(1, f.page ?? 1);
    const pageSize = f.pageSize ?? 25;
    return { rows: all.slice((page - 1) * pageSize, page * pageSize), total: all.length, page, pageSize };
  },
  async requeue(id) {
    return change((d) => {
      const r = d.rows.find((x) => x.id === id && x.status === "failed");
      if (!r) return false;
      Object.assign(r, { status: "queued", attempts: 0, error: null, not_before: now(), updated_at: now() });
      return true;
    });
  },

  async saveCart(c) {
    change((d) => {
      const have = d.carts.find((x) => x.id === c.id);
      const done_at = c.items.length ? null : now();
      if (!have) d.carts.push({ ...c, created_at: now(), updated_at: now(), reminded_at: null, done_at });
      else Object.assign(have, c, { updated_at: now(), done_at });
    });
  },
  async getCart(id) {
    return read().carts.find((c) => c.id === id) ?? null;
  },
  async dueCarts(before, after) {
    return read().carts.filter((c) => !c.reminded_at && !c.done_at && c.items.length > 0 && (c.email || c.phone) && c.updated_at <= before && c.updated_at >= after);
  },
  async markReminded(cart) {
    return change((d) => {
      const c = d.carts.find((x) => x.id === cart.id);
      if (!c || c.reminded_at || c.done_at) return false;
      c.reminded_at = now();
      const since = new Date(Date.now() - WEEK).toISOString();
      return !d.carts.some((x) => x.id !== c.id && (x.reminded_at ?? "") > since && ((c.email && x.email === c.email) || (c.phone && x.phone === c.phone) || (c.customer_id && x.customer_id === c.customer_id)));
    });
  },
  async closeCarts(by) {
    const hit = (c: SavedCart) => !c.done_at && ((by.cartId && c.id === by.cartId) || (by.customerId && c.customer_id === by.customerId) || (by.email && c.email === by.email));
    if (!read().carts.some(hit)) return;
    change((d) => d.carts.filter(hit).forEach((c) => (c.done_at = now())));
  },

  async optOut(a) {
    change((d) => void (d.optouts.includes(a) || d.optouts.push(a)));
  },
  async optIn(a) {
    if (read().optouts.includes(a)) change((d) => void (d.optouts = d.optouts.filter((x) => x !== a)));
  },
  async isOptedOut(a) {
    return read().optouts.includes(a);
  },
  async cleanup() {
    const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
    if (read().carts.some((c) => c.updated_at < old)) change((d) => void (d.carts = d.carts.filter((c) => c.updated_at >= old)));
  },
};
