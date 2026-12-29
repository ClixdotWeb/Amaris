/**
 * Runs once when the server starts: the background sender for email and WhatsApp messages, and error monitoring
 * (Sentry) when SENTRY_DSN is set. Nothing personal is sent (src/lib/monitoring.ts).
 */
export async function register() {
  // Written this way round so the edge build (middleware) leaves the imports out
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    if (process.env.SENTRY_DSN) {
      const [Sentry, { SENTRY_PRIVACY }] = await Promise.all([import("@sentry/nextjs"), import("./lib/monitoring")]);
      Sentry.init({ dsn: process.env.SENTRY_DSN, environment: process.env.SENTRY_ENVIRONMENT || "production", ...SENTRY_PRIVACY });
    }
    const { startWorker } = await import("./lib/notifications/worker");
    startWorker();
    // Online payments: unpaid orders are re-checked with Cashfree every few minutes, in case a webhook never arrives
    const { startPaymentRecheck } = await import("./lib/payments");
    startPaymentRecheck();
  }
}

/** Errors thrown while rendering a page or running an action / route (sent only when monitoring is on). */
export async function onRequestError(...args: unknown[]) {
  // Positive check, like register(): the edge build (middleware) then leaves Sentry out
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.SENTRY_DSN) {
    const Sentry = await import("@sentry/nextjs");
    (Sentry.captureRequestError as (...a: unknown[]) => void)(...args);
  }
}
