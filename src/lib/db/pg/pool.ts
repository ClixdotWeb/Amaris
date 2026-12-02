import "server-only";
import { Pool } from "pg";

// Kept on globalThis so hot reloads in development reuse the same connections.
const g = globalThis as unknown as { __amarisPool?: Pool };

export function pool(): Pool {
  if (!g.__amarisPool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is missing. Set it to the Postgres connection string.");
    g.__amarisPool = new Pool({
      connectionString,
      max: Number(process.env.DATABASE_POOL_MAX) || 10,
      connectionTimeoutMillis: 8_000,
      idleTimeoutMillis: 30_000,
      // A query that hangs must not hang the shop
      statement_timeout: 30_000,
      keepAlive: true,
    });
    // Without a listener, a dropped idle connection would stop the whole server
    g.__amarisPool.on("error", (e) => console.error("[db] idle connection lost:", e.message));
  }
  return g.__amarisPool;
}
