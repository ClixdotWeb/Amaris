import "server-only";
import { DATA_BACKEND } from "@/lib/data/mode";
import * as dev from "./dev/store";
import * as pg from "./pg/store";
import type { DevData } from "./dev/store";

/*
 * One store, two places to keep it. All business rules (src/lib/db/dev/) read and change the same data shape;
 * this file decides whether it lives in a local JSON file or in Postgres.
 */

if (DATA_BACKEND !== "dev" && DATA_BACKEND !== "postgres") throw new Error(`Unknown DATA_BACKEND "${DATA_BACKEND}". Use "dev" or "postgres".`);

/** Current data. Treat it as read-only: change it only through mutateStore(). */
export async function readStore(): Promise<DevData> {
  return DATA_BACKEND === "postgres" ? pg.readStore() : dev.readStore();
}

/**
 * Changes the store all-or-nothing, one change at a time: `fn` works on a copy, and the copy is saved only
 * if `fn` doesn't throw. `fn` must be synchronous.
 */
export async function mutateStore<T>(fn: (draft: DevData) => T): Promise<T> {
  return DATA_BACKEND === "postgres" ? pg.mutateStore(fn) : dev.mutateStore(fn);
}

/** Is the data reachable? Used by /api/health. */
export async function pingStore(): Promise<void> {
  if (DATA_BACKEND === "postgres") await pg.ping();
  else dev.readStore();
}
