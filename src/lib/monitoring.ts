/**
 * Error monitoring (Sentry). Off unless SENTRY_DSN is set (server) / NEXT_PUBLIC_SENTRY_DSN (browser, build time).
 * Nothing personal or payment-related is ever sent: no passwords, cookies, headers, request bodies, addresses,
 * phone numbers, emails, UPI ids, card numbers, Cashfree payment ids or sessions, or customer details. Order numbers
 * (AMR1234) are kept, so the shop can
 * find the order. Every event goes through scrubEvent() (see src/instrumentation.ts and instrumentation-client.ts).
 */

type Level = "error" | "warning" | "info";
type Json = unknown;

/** Keys whose values are never sent, whatever they hold. */
const SECRET_KEY = /pass|secret|token|cookie|auth|signature|sig$|email|phone|contact|mobile|address|line1|line2|pincode|full_?name|^name$|upi|card|cvv|vpa|session|^cf_|customer|bank_ref|payment_id|payment_method|razorpay|ip_?address|^ip$|key$/i;

const PATTERNS: [RegExp, string][] = [
  [/[\w.+-]+@[\w-]+(\.[\w-]+)*/g, "[email]"], // emails and UPI ids (name@okbank)
  [/([?&](key|token|k|a|restore)=)[^&#\s]*/gi, "$1[removed]"], // signed links (order keys, cart and opt-out links)
  [/\b(pay|order|rfnd|plink|cust)_[A-Za-z0-9]{6,}\b/g, "[payment-id]"], // Razorpay-style ids in old orders' notes
  [/\bsession_[A-Za-z0-9_-]{6,}/g, "[session]"], // Cashfree payment_session_id
];
/** Phone and card numbers: 10 or more digits, spaces or dashes allowed between them (dates and order numbers stay). */
const LONG_NUMBER = /\+?\d[\d\s-]{8,}\d/g;

export function scrubText(s: string): string {
  let out = s;
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  return out.replace(LONG_NUMBER, (m) => (m.replace(/\D/g, "").length >= 10 ? "[number]" : m));
}

export function scrubValue(v: Json, depth = 0): Json {
  if (depth > 6) return "[…]";
  if (typeof v === "string") return scrubText(v);
  if (Array.isArray(v)) return v.map((x) => scrubValue(x, depth + 1));
  if (v && typeof v === "object") {
    const out: Record<string, Json> = {};
    for (const [k, x] of Object.entries(v as Record<string, Json>)) out[k] = SECRET_KEY.test(k) ? "[removed]" : scrubValue(x, depth + 1);
    return out;
  }
  return v;
}

const stripQuery = (url: unknown) => (typeof url === "string" ? url.split("?")[0] : url);

type EventLike = {
  message?: string;
  user?: unknown;
  request?: { url?: string; cookies?: unknown; headers?: unknown; data?: unknown; query_string?: unknown; env?: unknown; method?: string };
  extra?: Record<string, Json>;
  tags?: Record<string, Json>;
  breadcrumbs?: { message?: string; data?: Record<string, Json> }[] | { values?: { message?: string; data?: Record<string, Json> }[] };
  exception?: { values?: { value?: string }[] };
  [k: string]: unknown;
};

/** Removes everything personal from a Sentry event (also used for breadcrumbs). Never throws. */
export function scrubEvent<T>(input: T): T {
  const event = input as unknown as EventLike;
  try {
    delete event.user;
    if (event.request) event.request = { url: stripQuery(event.request.url) as string | undefined, method: event.request.method };
    if (event.message) event.message = scrubText(event.message);
    if (event.extra) event.extra = scrubValue(event.extra) as Record<string, Json>;
    if (event.tags) event.tags = scrubValue(event.tags) as Record<string, Json>;
    for (const v of event.exception?.values ?? []) if (v.value) v.value = scrubText(v.value);
    const crumbs = Array.isArray(event.breadcrumbs) ? event.breadcrumbs : event.breadcrumbs?.values;
    for (const b of crumbs ?? []) scrubBreadcrumb(b);
  } catch {
    return { message: "[event dropped: could not be cleaned]" } as unknown as T;
  }
  return input;
}

export function scrubBreadcrumb<T>(input: T): T {
  const b = input as unknown as { message?: string; data?: Record<string, Json> };
  if (b.message) b.message = scrubText(b.message);
  if (b.data) {
    const d = scrubValue(b.data) as Record<string, Json>;
    if ("url" in b.data) d.url = scrubText(String(stripQuery(b.data.url)));
    b.data = d;
  }
  return input;
}

/**
 * Sentry settings shared by server and browser: collect nothing personal (Sentry 11's defaults collect cookies,
 * headers, bodies, query strings, user info and local variables). Every event is also cleaned by scrubEvent().
 */
export const SENTRY_PRIVACY: {
  tracesSampleRate: number;
  dataCollection: {
    userInfo: boolean; cookies: boolean; httpHeaders: boolean; httpBodies: never[]; urlQueryParams: boolean;
    graphQL: { document: boolean; variables: boolean }; genAI: { inputs: boolean; outputs: boolean }; mcp: { inputs: boolean; outputs: boolean };
    databaseQueryData: boolean; queues: boolean; stackFrameVariables: boolean;
  };
  beforeSend: <T>(event: T) => T;
  beforeBreadcrumb: <T>(b: T) => T;
} = {
  tracesSampleRate: 0,
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
  },
  beforeSend: <T>(event: T) => scrubEvent(event),
  beforeBreadcrumb: <T>(b: T) => scrubBreadcrumb(b),
};

/** Is monitoring on for the server? */
export const monitoringOn = () => !!process.env.SENTRY_DSN;

const pending = new Set<Promise<void>>();

/**
 * Reports something the shop should know about (failed payment, webhook problem, message that couldn't be sent).
 * Fire and forget: never throws, never slows the request. `context` is cleaned like every other event.
 */
export function report(level: Level, message: string, context: Record<string, Json> = {}, error?: unknown): Promise<void> {
  if (!monitoringOn()) return Promise.resolve();
  const job = (async () => {
    try {
      const Sentry = await import("@sentry/nextjs");
      const extra = scrubValue(context) as Record<string, Json>;
      if (error instanceof Error) {
        const e = new Error(scrubText(`${message}: ${error.message}`));
        e.name = error.name;
        e.stack = error.stack ? scrubText(error.stack) : undefined;
        Sentry.captureException(e, { level, extra });
      } else Sentry.captureMessage(scrubText(message), { level, extra });
    } catch {
      // Monitoring must never break the shop
    }
  })();
  pending.add(job);
  void job.finally(() => pending.delete(job));
  return job;
}

/** Waits for reports in flight (tests, and before the process exits). */
export async function flushReports() {
  await Promise.all([...pending]);
}
