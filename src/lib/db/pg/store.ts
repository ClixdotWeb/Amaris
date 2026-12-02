import "server-only";
import type { PoolClient } from "pg";
import { unstable_noStore as noStore } from "next/cache";
import { pool } from "./pool";
import { STORE_SCHEMA, upgrade, type DevData } from "../dev/store";
import { initialStore } from "./initial";

/**
 * The shop's data in Postgres. Every list in DevData is a table (id, data jsonb), so each product, order,
 * customer… is its own row. settings and content are single rows in amaris_meta.
 *
 * Reading: a copy is kept in memory with a version number; every read checks the version in the database first,
 * so several running copies of the app (e.g. during a deploy) always see the latest data.
 * Writing: one change at a time across all copies of the app (the version row is locked), inside one
 * transaction, saving only the rows that changed. A failure saves nothing.
 */
const TABLES = [
  "categories",
  "products",
  "variants",
  "images",
  "customers",
  "orders",
  "order_items",
  "admins",
  "activity",
  "stock_movements",
  "collections",
  "size_charts",
  "coupons",
  "reviews",
] as const satisfies readonly (keyof DevData)[];
type Table = (typeof TABLES)[number];
const SINGLES = ["settings", "content"] as const;

/** Logs grow for ever; only the newest lines are loaded (older ones stay in the database untouched). */
const KEEP_IN_MEMORY: Partial<Record<Table, number>> = { activity: 5_000, stock_movements: 10_000 };

const LOCK = 748_301; // advisory lock for creating tables
const sqlName = (t: Table) => `amaris_${t}`;

/** JSON Postgres accepts: no NUL characters and no broken emoji halves in any text. */
const toJson = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "string" ? x.replaceAll("\0", "").toWellFormed() : x));

type Row = { id: string };
type Cache = { version: string; data: DevData; json: Map<string, string> };
const g = globalThis as unknown as { __amarisPg?: { cache?: Cache; ready?: Promise<void>; loading?: Promise<Cache> } };
const state = (g.__amarisPg ??= {});

async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool().connect();
  let broken: Error | undefined;
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK").catch((err) => (broken = err));
    throw e;
  } finally {
    c.release(broken);
  }
}

/** Creates the tables and the starting data the first time, and upgrades older data. Safe to run at every start. */
async function prepare() {
  await tx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock($1)", [LOCK]);
    await c.query(`CREATE TABLE IF NOT EXISTS amaris_meta (
      id int PRIMARY KEY CHECK (id = 1),
      version bigint NOT NULL DEFAULT 1,
      schema int NOT NULL,
      seeded_at timestamptz NOT NULL DEFAULT now(),
      settings jsonb NOT NULL,
      content jsonb NOT NULL
    )`);
    for (const t of TABLES)
      await c.query(`CREATE TABLE IF NOT EXISTS ${sqlName(t)} (
        id text PRIMARY KEY,
        pos bigserial NOT NULL UNIQUE,
        data jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows } = await c.query("SELECT schema FROM amaris_meta WHERE id = 1");
    if (!rows.length) {
      const d = initialStore();
      await c.query("INSERT INTO amaris_meta (id, schema, settings, content) VALUES (1, $1, $2, $3)", [
        STORE_SCHEMA,
        JSON.stringify(d.settings),
        JSON.stringify(d.content),
      ]);
      for (const t of TABLES) await upsert(c, t, d[t] as Row[]);
      console.log(`[db] new database: ${d.categories.length} categories, ${d.products.length} products.`);
    } else if (rows[0].schema > STORE_SCHEMA) {
      throw new Error(`The database was made by a newer version of the app (schema ${rows[0].schema}, this app knows ${STORE_SCHEMA}).`);
    } else if (rows[0].schema < STORE_SCHEMA) {
      const before = await load(c, true);
      const draft = structuredClone(before.data);
      upgrade(draft);
      await save(c, before, draft);
      await c.query("UPDATE amaris_meta SET schema = $1 WHERE id = 1", [STORE_SCHEMA]);
      console.log(`[db] data upgraded from schema ${rows[0].schema} to ${STORE_SCHEMA}.`);
    }
  });
}

function ready() {
  // A failed attempt is forgotten, so the app recovers by itself once the database is back
  state.ready ??= prepare().catch((e) => {
    state.ready = undefined;
    throw e;
  });
  return state.ready;
}

async function upsert(c: PoolClient, t: Table, rows: Row[]) {
  for (let i = 0; i < rows.length; i += 500) {
    const part = rows.slice(i, i + 500);
    // WITH ORDINALITY keeps the list order for new rows
    await c.query(
      `INSERT INTO ${sqlName(t)} (id, data)
       SELECT x.id, x.data FROM unnest($1::text[], $2::jsonb[]) WITH ORDINALITY AS x(id, data, n) ORDER BY x.n
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [part.map((r) => r.id), part.map(toJson)],
    );
  }
}

/** Everything, read inside one transaction so the parts belong together. */
async function load(c: PoolClient, all = false): Promise<Cache> {
  const meta = (await c.query("SELECT version, schema, seeded_at, settings, content FROM amaris_meta WHERE id = 1")).rows[0];
  const data = { version: 1, schema: meta.schema, seeded_at: meta.seeded_at.toISOString(), settings: meta.settings, content: meta.content } as unknown as DevData;
  const json = new Map<string, string>();
  for (const s of SINGLES) json.set(s, toJson(data[s]));
  for (const t of TABLES) {
    const max = all ? undefined : KEEP_IN_MEMORY[t];
    const { rows } = await c.query(
      max ? `SELECT data FROM (SELECT pos, data FROM ${sqlName(t)} ORDER BY pos DESC LIMIT ${max}) x ORDER BY pos` : `SELECT data FROM ${sqlName(t)} ORDER BY pos`,
    );
    const list = rows.map((r) => r.data as Row);
    (data as unknown as Record<string, Row[]>)[t] = list;
    for (const r of list) json.set(`${t}:${r.id}`, toJson(r));
  }
  return { version: String(meta.version), data, json };
}

/** Writes the difference between `before` and `draft`; returns the new cache (version not raised yet). */
async function save(c: PoolClient, before: Cache, draft: DevData) {
  const json = new Map<string, string>();
  let changed = false;
  for (const s of SINGLES) {
    const text = toJson(draft[s]);
    json.set(s, text);
    if (text !== before.json.get(s)) {
      changed = true;
      await c.query(`UPDATE amaris_meta SET ${s} = $1 WHERE id = 1`, [text]);
    }
  }
  for (const t of TABLES) {
    const put: Row[] = [];
    for (const r of draft[t] as Row[]) {
      const key = `${t}:${r.id}`;
      const text = toJson(r);
      json.set(key, text);
      if (text !== before.json.get(key)) put.push(r);
    }
    const gone = (before.data[t] as Row[]).filter((r) => !json.has(`${t}:${r.id}`)).map((r) => r.id);
    if (put.length) await upsert(c, t, put);
    if (gone.length) await c.query(`DELETE FROM ${sqlName(t)} WHERE id = ANY($1)`, [gone]);
    changed ||= put.length > 0 || gone.length > 0;
  }
  return { json, changed };
}

export async function readStore(): Promise<DevData> {
  // Pages that read the store always show the latest data (never a copy saved at build time)
  try {
    noStore();
  } catch (e) {
    // Tells Next the page can't be prerendered; must reach Next while it is building
    if ((e as { digest?: string })?.digest) throw e;
  }
  await ready();
  const { rows } = await pool().query("SELECT version FROM amaris_meta WHERE id = 1");
  if (!rows.length) throw new Error("The database is not set up (amaris_meta is empty).");
  const version = String(rows[0].version);
  if (state.cache?.version === version) return state.cache.data;
  // Several requests at once load it once
  state.loading ??= tx(async (c) => {
    await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    return load(c);
  }).finally(() => (state.loading = undefined));
  const fresh = await state.loading;
  keep(fresh);
  // A load that started before the version we saw was written is out of date: read it once more
  if (BigInt(fresh.version) < BigInt(version)) {
    const again = await tx(async (c) => {
      await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      return load(c);
    });
    keep(again);
    return again.data;
  }
  return fresh.data;
}

/** Never replace the copy in memory with an older one. */
function keep(c: Cache) {
  if (!state.cache || BigInt(c.version) >= BigInt(state.cache.version)) state.cache = c;
}

export async function mutateStore<T>(fn: (draft: DevData) => T): Promise<T> {
  await ready();
  let next: Cache | undefined;
  const result = await tx(async (c) => {
    // Waits for any other change to finish (also in another copy of the app)
    const version = String((await c.query("SELECT version FROM amaris_meta WHERE id = 1 FOR UPDATE")).rows[0].version);
    const before = state.cache?.version === version ? state.cache : await load(c);
    const draft = structuredClone(before.data);
    const out = fn(draft);
    const { json, changed } = await save(c, before, draft);
    if (changed) {
      const v = (await c.query("UPDATE amaris_meta SET version = version + 1 WHERE id = 1 RETURNING version")).rows[0].version;
      next = { version: String(v), data: draft, json };
    }
    return out;
  });
  if (next) keep(next);
  return result;
}

export async function ping() {
  await ready();
  await pool().query("SELECT 1 FROM amaris_meta WHERE id = 1");
}
