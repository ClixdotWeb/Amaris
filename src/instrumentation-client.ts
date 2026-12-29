/**
 * Browser error monitoring, only when NEXT_PUBLIC_SENTRY_DSN was set at build time. The SDK is loaded on demand,
 * so without it the shop's pages carry no extra code. Same cleaning as the server (src/lib/monitoring.ts).
 */
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
if (dsn) {
  void Promise.all([import("@sentry/nextjs"), import("./lib/monitoring")]).then(([Sentry, { SENTRY_PRIVACY }]) =>
    Sentry.init({ dsn, environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || "production", ...SENTRY_PRIVACY }),
  );
}
