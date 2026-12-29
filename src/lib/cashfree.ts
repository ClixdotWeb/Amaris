import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Cashfree, CFEnvironment } from "cashfree-pg";

/**
 * Cashfree Payments (server only). Official SDK `cashfree-pg` 6.x, which calls API version 2026-01-01 (the latest in
 * Cashfree's docs). Its webhook check compares with ===, so verifyCashfreeWebhook below does it in constant time. Settings, read when used so they can change in Coolify without a rebuild:
 *   CASHFREE_APP_ID, CASHFREE_SECRET_KEY  from the Cashfree dashboard (Developers → API Keys). Never sent to the browser.
 *   CASHFREE_ENV                          "sandbox" or "production"; anything else = online payment is off.
 * Our amounts are whole paise; Cashfree's are rupees with up to 2 decimals. Convert only with toRupees / toPaise.
 */

export type CashfreeEnv = "sandbox" | "production";
export type CashfreeConfig = { ok: true; appId: string; secret: string; env: CashfreeEnv } | { ok: false; error: string };

export function cashfreeConfig(): CashfreeConfig {
  const appId = (process.env.CASHFREE_APP_ID ?? "").trim();
  const secret = (process.env.CASHFREE_SECRET_KEY ?? "").trim();
  const env = (process.env.CASHFREE_ENV ?? "").trim().toLowerCase();
  if (!appId || !secret) return { ok: false, error: "CASHFREE_APP_ID and CASHFREE_SECRET_KEY are not set." };
  if (env !== "sandbox" && env !== "production") return { ok: false, error: 'CASHFREE_ENV must be "sandbox" or "production".' };
  return { ok: true, appId, secret, env };
}
export const cashfreeConfigured = () => cashfreeConfig().ok;

/** Paise (integer) → rupees for Cashfree (number with at most 2 decimals). */
export function toRupees(paise: number): number {
  if (!Number.isInteger(paise) || paise < 0) throw new Error(`Amount must be whole paise, got ${paise}`);
  return Math.round(paise) / 100;
}
/** Rupees from Cashfree (number or string) → paise (integer). */
export function toPaise(rupees: number | string): number {
  const n = typeof rupees === "string" ? Number(rupees) : rupees;
  if (!Number.isFinite(n)) return NaN;
  return Math.round(n * 100);
}

/** What we keep of a Cashfree order. */
export type CfOrder = { cfOrderId: string; status: string; amountPaise: number; currency: string; sessionId: string | null; shopOrderId: string | null };
export type CfPayment = { cfPaymentId: string; status: string; amountPaise: number; currency: string };

/** A Cashfree call that failed. `status` is the HTTP status (undefined when Cashfree couldn't be reached). */
export class CashfreeError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "CashfreeError";
  }
}

function client() {
  const c = cashfreeConfig();
  if (!c.ok) throw new CashfreeError(c.error);
  // The 7th argument switches OFF the SDK's own error analytics, which would start Sentry with Cashfree's DSN and send
  // our errors (with customer details) to Cashfree, and replace our own Sentry set-up.
  return new Cashfree(c.env === "production" ? CFEnvironment.PRODUCTION : CFEnvironment.SANDBOX, c.appId, c.secret, undefined, undefined, undefined, false);
}

function fail(e: unknown, what: string): never {
  const err = e as { response?: { status?: number; data?: { code?: string; message?: string } }; message?: string };
  const status = err.response?.status;
  const code = err.response?.data?.code;
  throw new CashfreeError(`Cashfree ${what} failed${status ? ` (${status}${code ? ` ${code}` : ""})` : ": not reachable"}`, status, code);
}

type RawOrder = { order_id?: string; order_status?: string; order_amount?: number | string; order_currency?: string; payment_session_id?: string; order_tags?: Record<string, string> | null };
const shape = (o: RawOrder): CfOrder => ({
  cfOrderId: String(o.order_id ?? ""),
  status: String(o.order_status ?? ""),
  amountPaise: toPaise(o.order_amount ?? NaN),
  currency: String(o.order_currency ?? ""),
  sessionId: o.payment_session_id ?? null,
  shopOrderId: o.order_tags?.shop_order ?? null,
});

export type NewCfOrder = {
  cfOrderId: string;
  shopOrderId: string;
  orderNumber: string;
  amountPaise: number;
  customer: { id: string; name: string; email: string; phone: string };
  returnUrl: string;
  notifyUrl: string | null;
  expiresAt: Date;
};

/** Creates the Cashfree order. If that id already exists (a parallel request made it), returns the existing one. */
export async function createCfOrder(o: NewCfOrder): Promise<CfOrder> {
  const request = {
    order_id: o.cfOrderId,
    order_amount: toRupees(o.amountPaise),
    order_currency: "INR",
    customer_details: { customer_id: o.customer.id, customer_name: o.customer.name, customer_email: o.customer.email, customer_phone: o.customer.phone },
    order_meta: { return_url: o.returnUrl, ...(o.notifyUrl ? { notify_url: o.notifyUrl } : {}) },
    order_expiry_time: o.expiresAt.toISOString(),
    order_note: `Order ${o.orderNumber}`,
    order_tags: { shop_order: o.shopOrderId, order_number: o.orderNumber },
  };
  try {
    const r = await client().PGCreateOrder(request as never);
    return shape(r.data as RawOrder);
  } catch (e) {
    const status = (e as { response?: { status?: number } }).response?.status;
    if (status === 409) {
      const existing = await fetchCfOrder(o.cfOrderId);
      if (existing) return existing;
    }
    fail(e, "create order");
  }
}

/** The Cashfree order, or null if Cashfree doesn't know it. Throws if Cashfree can't be reached. */
export async function fetchCfOrder(cfOrderId: string): Promise<CfOrder | null> {
  try {
    return shape((await client().PGFetchOrder(cfOrderId)).data as RawOrder);
  } catch (e) {
    if ((e as { response?: { status?: number } }).response?.status === 404) return null;
    fail(e, "get order");
  }
}

export async function fetchCfPayments(cfOrderId: string): Promise<CfPayment[]> {
  try {
    const rows = ((await client().PGOrderFetchPayments(cfOrderId)).data ?? []) as { cf_payment_id?: number | string; payment_status?: string; payment_amount?: number | string; payment_currency?: string }[];
    return rows.map((p) => ({ cfPaymentId: String(p.cf_payment_id ?? ""), status: String(p.payment_status ?? ""), amountPaise: toPaise(p.payment_amount ?? NaN), currency: String(p.payment_currency ?? "") }));
  } catch (e) {
    fail(e, "get payments");
  }
}

/** Ends an ACTIVE Cashfree order so nothing more can be paid on it (docs: PATCH /orders/{id}, order_status TERMINATED).
 * Returns the order afterwards: TERMINATED, TERMINATION_REQUESTED (still processing) or PAID (a payment won the race). */
export async function terminateCfOrder(cfOrderId: string): Promise<CfOrder> {
  try {
    return shape((await client().PGTerminateOrder(cfOrderId, { order_status: "TERMINATED" } as never)).data as RawOrder);
  } catch (e) {
    fail(e, "terminate order");
  }
}

/**
 * Webhook signature (Cashfree docs, "Signature verification"): Base64(HMAC-SHA256(timestamp + rawBody, secret key)).
 * Must be given the body exactly as received (parsing it first can change 170.00 into 170). Constant-time compare.
 */
export function verifyCashfreeWebhook(rawBody: string, signature: string | null | undefined, timestamp: string | null | undefined): boolean {
  const c = cashfreeConfig();
  if (!c.ok || !signature || !timestamp) return false;
  const expected = Buffer.from(createHmac("sha256", c.secret).update(timestamp + rawBody).digest("base64"));
  const got = Buffer.from(signature);
  return expected.length === got.length && timingSafeEqual(expected, got);
}
