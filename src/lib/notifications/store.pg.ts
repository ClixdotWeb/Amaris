import "server-only";
import { randomUUID } from "node:crypto";
import { pool } from "@/lib/db/pg/pool";
import type { Notification, NotifyStore, SavedCart } from "./types";

/** Postgres: amaris_notifications (queue + log), amaris_carts, amaris_optouts. Safe with several copies of the app. */
const g = globalThis as unknown as { __amarisNotifyReady?: Promise<void> };
const LOCK = 748_302;

async function prepare() {
  const c = await pool().connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock($1)", [LOCK]);
    await c.query(`CREATE TABLE IF NOT EXISTS amaris_notifications (
      id uuid PRIMARY KEY,
      key text NOT NULL UNIQUE,
      event text NOT NULL,
      channel text NOT NULL,
      audience text NOT NULL,
      recipient text NOT NULL,
      order_id text,
      data jsonb NOT NULL DEFAULT '{}',
      status text NOT NULL,
      attempts int NOT NULL DEFAULT 0,
      error text,
      provider_id text,
      not_before timestamptz NOT NULL DEFAULT now(),
      locked_until timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      sent_at timestamptz
    )`);
    await c.query("CREATE INDEX IF NOT EXISTS amaris_notifications_due ON amaris_notifications (not_before) WHERE status IN ('queued', 'sending')");
    await c.query("CREATE INDEX IF NOT EXISTS amaris_notifications_order ON amaris_notifications (order_id)");
    await c.query("CREATE INDEX IF NOT EXISTS amaris_notifications_provider ON amaris_notifications (provider_id)");
    await c.query("CREATE INDEX IF NOT EXISTS amaris_notifications_created ON amaris_notifications (created_at DESC)");
    await c.query(`CREATE TABLE IF NOT EXISTS amaris_carts (
      id text PRIMARY KEY,
      customer_id text,
      email text,
      phone text,
      whatsapp_consent boolean NOT NULL DEFAULT false,
      items jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      reminded_at timestamptz,
      done_at timestamptz
    )`);
    await c.query("CREATE INDEX IF NOT EXISTS amaris_carts_due ON amaris_carts (updated_at) WHERE reminded_at IS NULL AND done_at IS NULL");
    await c.query("CREATE TABLE IF NOT EXISTS amaris_optouts (address text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now())");
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
function ready() {
  g.__amarisNotifyReady ??= prepare().catch((e) => {
    g.__amarisNotifyReady = undefined;
    throw e;
  });
  return g.__amarisNotifyReady;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function q(sql: string, params: unknown[] = []): Promise<any[]> {
  await ready();
  return (await pool().query(sql, params)).rows;
}
const iso = (v: Date | null) => (v ? v.toISOString() : null);
/* eslint-disable @typescript-eslint/no-explicit-any */
const note = (r: any): Notification => ({ ...r, not_before: iso(r.not_before), locked_until: iso(r.locked_until), created_at: iso(r.created_at), updated_at: iso(r.updated_at), sent_at: iso(r.sent_at) });
const cart = (r: any): SavedCart => ({ ...r, created_at: iso(r.created_at), updated_at: iso(r.updated_at), reminded_at: iso(r.reminded_at), done_at: iso(r.done_at) });
/* eslint-enable @typescript-eslint/no-explicit-any */
const clean = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "string" ? x.replaceAll("\0", "").toWellFormed() : x));

export const pgNotifyStore: NotifyStore = {
  async add(rows) {
    if (!rows.length) return 0;
    const out = await q(
      `INSERT INTO amaris_notifications (id, key, event, channel, audience, recipient, order_id, data, status, error, not_before)
       SELECT x.id, x.key, x.event, x.channel, x.audience, x.recipient, x.order_id, x.data, x.status, x.error, COALESCE(x.not_before, now())
       FROM jsonb_to_recordset($1::jsonb) AS x(id uuid, key text, event text, channel text, audience text, recipient text, order_id text, data jsonb, status text, error text, not_before timestamptz)
       ON CONFLICT (key) DO NOTHING RETURNING id`,
      [
        clean(
          rows.map(({ skip, ...r }) => ({ ...r, id: randomUUID(), order_id: r.order_id ?? null, data: r.data ?? {}, status: skip ? "skipped" : "queued", error: skip ?? null })),
        ),
      ],
    );
    return out.length;
  },
  async claim(limit) {
    const rows = await q(
      `UPDATE amaris_notifications SET status = 'sending', attempts = attempts + 1, locked_until = now() + interval '2 minutes', updated_at = now()
       WHERE id IN (SELECT id FROM amaris_notifications WHERE status = 'queued' AND not_before <= now() ORDER BY not_before LIMIT $1 FOR UPDATE SKIP LOCKED)
       RETURNING *`,
      [limit],
    );
    return rows.map(note);
  },
  async stale() {
    return (await q("SELECT * FROM amaris_notifications WHERE status = 'sending' AND locked_until < now() LIMIT 100")).map(note);
  },
  async update(id, patch) {
    const keys = (["status", "error", "provider_id", "not_before", "sent_at", "attempts"] as const).filter((k) => k in patch);
    if (!keys.length) return;
    await q(`UPDATE amaris_notifications SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1`, [id, ...keys.map((k) => patch[k] ?? null)]);
  },
  async get(id) {
    const r = await q("SELECT * FROM amaris_notifications WHERE id = $1", [id]);
    return r[0] ? note(r[0]) : null;
  },
  async byProviderId(pid) {
    const r = await q("SELECT * FROM amaris_notifications WHERE provider_id = $1 LIMIT 1", [pid]);
    return r[0] ? note(r[0]) : null;
  },
  async forOrder(orderId) {
    return (await q("SELECT * FROM amaris_notifications WHERE order_id = $1 ORDER BY created_at DESC LIMIT 200", [orderId])).map(note);
  },
  async list(f) {
    const page = Math.max(1, Math.floor(f.page ?? 1));
    const pageSize = f.pageSize ?? 25;
    const rows = await q("SELECT * FROM amaris_notifications WHERE ($1::text IS NULL OR status = $1) ORDER BY created_at DESC LIMIT $2 OFFSET $3", [f.status ?? null, pageSize, (page - 1) * pageSize]);
    const total = (await q("SELECT count(*)::int AS n FROM amaris_notifications WHERE ($1::text IS NULL OR status = $1)", [f.status ?? null]))[0].n as number;
    return { rows: rows.map(note), total, page, pageSize };
  },
  async requeue(id) {
    return (await q("UPDATE amaris_notifications SET status = 'queued', attempts = 0, error = NULL, not_before = now(), updated_at = now() WHERE id = $1 AND status = 'failed' RETURNING id", [id])).length > 0;
  },

  async saveCart(c) {
    await q(
      `INSERT INTO amaris_carts (id, customer_id, email, phone, whatsapp_consent, items, done_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, CASE WHEN $7 THEN now() END)
       ON CONFLICT (id) DO UPDATE SET customer_id = EXCLUDED.customer_id, email = EXCLUDED.email, phone = EXCLUDED.phone,
         whatsapp_consent = EXCLUDED.whatsapp_consent, items = EXCLUDED.items, updated_at = now(), done_at = EXCLUDED.done_at`,
      [c.id, c.customer_id, c.email, c.phone, c.whatsapp_consent, clean(c.items), c.items.length === 0],
    );
  },
  async getCart(id) {
    const r = await q("SELECT * FROM amaris_carts WHERE id = $1", [id]);
    return r[0] ? cart(r[0]) : null;
  },
  async dueCarts(before, after) {
    return (
      await q(
        `SELECT * FROM amaris_carts WHERE reminded_at IS NULL AND done_at IS NULL AND jsonb_array_length(items) > 0
         AND (email IS NOT NULL OR phone IS NOT NULL) AND updated_at <= $1 AND updated_at >= $2 ORDER BY updated_at LIMIT 50`,
        [before, after],
      )
    ).map(cart);
  },
  async markReminded(c) {
    if (!(await q("UPDATE amaris_carts SET reminded_at = now() WHERE id = $1 AND reminded_at IS NULL AND done_at IS NULL RETURNING id", [c.id])).length) return false;
    const before = await q(
      `SELECT 1 FROM amaris_carts WHERE id <> $1 AND reminded_at > now() - interval '7 days'
       AND (email = $2::text OR phone = $3::text OR customer_id = $4::text) LIMIT 1`,
      [c.id, c.email, c.phone, c.customer_id],
    );
    return before.length === 0;
  },
  async closeCarts(by) {
    await q("UPDATE amaris_carts SET done_at = now() WHERE done_at IS NULL AND (id = $1::text OR customer_id = $2::text OR email = $3::text)", [by.cartId ?? null, by.customerId ?? null, by.email ?? null]);
  },

  async optOut(a) {
    await q("INSERT INTO amaris_optouts (address) VALUES ($1) ON CONFLICT DO NOTHING", [a]);
  },
  async optIn(a) {
    await q("DELETE FROM amaris_optouts WHERE address = $1", [a]);
  },
  async isOptedOut(a) {
    return (await q("SELECT 1 FROM amaris_optouts WHERE address = $1", [a])).length > 0;
  },
  async cleanup() {
    await q("DELETE FROM amaris_carts WHERE updated_at < now() - interval '30 days'");
  },
};
