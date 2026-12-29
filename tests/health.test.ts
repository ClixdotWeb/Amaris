import { describe, expect, it, vi } from "vitest";

/* /api/health answers 503 when the database can't be reached (Coolify then marks the container unhealthy). */

const sent = vi.hoisted(() => ({ events: [] as unknown[] }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: (...a: unknown[]) => sent.events.push(a), captureException: (...a: unknown[]) => sent.events.push(a) }));

describe("health check", () => {
  it("is 503 with the database down, and it is reported", async () => {
    process.env.DATA_BACKEND = "postgres";
    process.env.DATABASE_URL = "postgres://nobody@127.0.0.1:1/none"; // nothing listens on port 1
    process.env.SENTRY_DSN = "https://publickey@o1.ingest.sentry.io/1";
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.resetModules();
    const { GET } = await import("@/app/api/health/route");
    const { flushReports } = await import("@/lib/monitoring");
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "error" });
    await flushReports();
    const [first] = sent.events as [unknown, { level: string }][];
    expect(first[0] instanceof Error ? first[0].message : String(first[0])).toMatch(/Health check failed/);
    expect(first[1].level).toBe("error");
  });
});
