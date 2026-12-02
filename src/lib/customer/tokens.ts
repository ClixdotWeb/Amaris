import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signed tokens for customers (session, password reset, guest orders, order links). Keyed by ADMIN_SESSION_SECRET
 * with a different purpose for each, so one kind of token can never be used as another (or as an admin session).
 */
export const CUSTOMER_COOKIE = "amaris_customer";
export const CUSTOMER_SESSION_DAYS = 30;
/** Orders placed from this browser (guests see their confirmation and invoice with it). */
export const ORDERS_COOKIE = "amaris_orders";
export const ORDERS_COOKIE_DAYS = 30;

function secret() {
  const s = process.env.ADMIN_SESSION_SECRET ?? "";
  if (s.length < 32) throw new Error("ADMIN_SESSION_SECRET is missing or shorter than 32 characters.");
  return s;
}

const sign = (purpose: string, body: string) => createHmac("sha256", secret()).update(`${purpose}.${body}`).digest("base64url");

function same(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function seal(purpose: string, payload: unknown) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(purpose, body)}`;
}

function open<T>(purpose: string, token: string | undefined): T | null {
  const [body, sig] = (token ?? "").split(".");
  if (!body || !sig || !same(sig, sign(purpose, body))) return null;
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

/** Changes when the password changes, so old sessions and used reset links stop working. */
export const fingerprint = (passwordHash: string | null) => sign("fingerprint", passwordHash ?? "none").slice(0, 16);

type Session = { id: string; v: string; exp: number };

export const createCustomerToken = (id: string, passwordHash: string) =>
  seal("customer", { id, v: fingerprint(passwordHash), exp: Date.now() + CUSTOMER_SESSION_DAYS * 86_400_000 } satisfies Session);

export function readCustomerToken(token: string | undefined): Session | null {
  const s = open<Session>("customer", token);
  return s && typeof s.id === "string" && s.exp > Date.now() ? s : null;
}

const RESET_HOURS = 1;
export const createResetToken = (id: string, passwordHash: string | null) =>
  seal("reset", { id, v: fingerprint(passwordHash), exp: Date.now() + RESET_HOURS * 3_600_000 } satisfies Session);

export function readResetToken(token: string | undefined): Session | null {
  const s = open<Session>("reset", token);
  return s && typeof s.id === "string" && s.exp > Date.now() ? s : null;
}

/** For the link in order emails: whoever has the email may open that one order. */
export const orderKey = (orderId: string) => sign("order", orderId).slice(0, 32);
export const validOrderKey = async (orderId: string, key: string) => same(key, orderKey(orderId));

/** For the link in a cart reminder, and for stopping reminders to an address. */
export const cartKey = (cartId: string) => sign("cart", cartId).slice(0, 32);
export const validCartKey = (cartId: string, key: string) => same(key, cartKey(cartId));
export const stopKey = (address: string) => sign("stop", address).slice(0, 32);
export const validStopKey = (address: string, key: string) => same(key, stopKey(address));

export async function readOrdersCookie(token: string | undefined): Promise<string[]> {
  const v = open<string[]>("orders", token);
  return Array.isArray(v) ? v : [];
}
/** Adds an order to the browser's list (the latest 15). */
export async function addToOrdersCookie(token: string | undefined, orderId: string): Promise<string> {
  const ids = (await readOrdersCookie(token)).filter((x) => x !== orderId);
  return seal("orders", [orderId, ...ids].slice(0, 15));
}

type Verify = { id: string; email: string; exp: number };
const VERIFY_DAYS = 7;
export const createVerifyToken = (id: string, email: string) => seal("verify", { id, email, exp: Date.now() + VERIFY_DAYS * 86_400_000 } satisfies Verify);
export function readVerifyToken(token: string | undefined): Verify | null {
  const v = open<Verify>("verify", token);
  return v && v.exp > Date.now() ? v : null;
}
