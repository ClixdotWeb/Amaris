import "server-only";
import type { AdminDb } from "./types";
import { devDb } from "./dev";

/**
 * Data access for the dashboard and the shop. Where the data lives is decided in ./store.ts
 * (DATA_BACKEND: "dev" = local file, "postgres" = Postgres on Coolify); the rules are the same either way.
 */
export const db: AdminDb = devDb;
export { DATA_BACKEND } from "@/lib/data/mode";
export * from "./types";
