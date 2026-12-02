import "server-only";
import crypto from "node:crypto";
import Razorpay from "razorpay";

/** Read when used (not at build time), so keys can be changed in Coolify without rebuilding. */
export const razorpayKeyId = () => process.env.RAZORPAY_KEY_ID || "";
export const razorpayConfigured = () => !!razorpayKeyId() && !!process.env.RAZORPAY_KEY_SECRET;

let instance: Razorpay | null = null;
export function razorpay() {
  if (!razorpayConfigured()) throw new Error("Razorpay keys are missing (RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET).");
  instance ??= new Razorpay({ key_id: razorpayKeyId(), key_secret: process.env.RAZORPAY_KEY_SECRET! });
  return instance;
}

function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/** Verifies the signature returned to the browser by Razorpay Checkout. */
export function verifyPaymentSignature(orderId: string, paymentId: string, signature: string) {
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!secret) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
  return safeEqual(expected, signature);
}

/** Verifies the X-Razorpay-Signature header on webhooks (HMAC of the raw body). */
export function verifyWebhookSignature(rawBody: string, signature: string) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  return safeEqual(expected, signature);
}
