/**
 * Which data store is in use. Safe to import from middleware and pages (no secrets leave the server).
 *   dev       local development store in .data/ (this computer only)
 *   postgres  Postgres (Coolify). Used automatically when DATABASE_URL is set.
 */
export const DATA_BACKEND: string = process.env.DATA_BACKEND || (process.env.DATABASE_URL ? "postgres" : "dev");

/**
 * Test payments (nothing is charged) are offered only on the local development store,
 * and never in production (LOCAL_PREVIEW=1 is the fast local preview on this computer).
 */
export const TEST_PAYMENTS =
  DATA_BACKEND === "dev" && (process.env.NODE_ENV !== "production" || process.env.LOCAL_PREVIEW === "1");
