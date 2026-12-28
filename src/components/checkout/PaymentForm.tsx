"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Script from "next/script";
import { Banknote, Building2, CreditCard, Lock, ShieldCheck, Smartphone } from "lucide-react";
import { payTestOrder, placeCodOrder, startOnlinePayment } from "@/app/(shop)/checkout/pay/actions";
import { useCart } from "@/components/cart/CartProvider";
import { COUPON_KEY } from "@/components/cart/CouponBox";
import { formatINR } from "@/lib/format";
import { site, whatsappLink } from "@/config/site";
import { clearBuyNow, clearCheckoutDetails } from "./useCheckoutItems";

const METHODS = [
  { key: "upi", label: "UPI", hint: "Google Pay, PhonePe, Paytm", icon: Smartphone },
  { key: "card", label: "Card", hint: "Debit or credit card", icon: CreditCard },
  { key: "netbanking", label: "Net banking", hint: "All major banks", icon: Building2 },
  { key: "cod", label: "Cash on delivery", hint: "Pay when it arrives", icon: Banknote },
] as const;
const BANKS = ["State Bank of India", "Federal Bank", "South Indian Bank", "HDFC Bank", "ICICI Bank", "Canara Bank", "Axis Bank"];

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void; on: (e: string, cb: (r: unknown) => void) => void };
  }
}

/** Razorpay shows its own choice of UPI, card and net banking, so the shop offers it as one option. */
const ONLINE = { key: "online", label: "Pay online", hint: "UPI, cards, net banking", icon: CreditCard } as const;
const COD = METHODS[3];

/**
 * Payment step: Razorpay (when its keys are set) and / or cash on delivery. On the local development store online
 * payment is a test: nothing is charged, the order is marked paid exactly as Razorpay's confirmation would.
 */
export function PaymentForm({
  orderId,
  orderKey,
  total,
  buyNow = false,
  cod = null,
  online,
}: {
  orderId: string;
  /** From an emailed payment link */
  orderKey?: string;
  total: number;
  buyNow?: boolean;
  /** Cash on delivery offered for this order (null = not offered), with its charge */
  cod?: { fee: number } | null;
  /** How online payment works here; null = not available */
  online: "razorpay" | "test" | null;
}) {
  const methods = [...(online === "test" ? METHODS.slice(0, 3) : online === "razorpay" ? [ONLINE] : []), ...(cod ? [COD] : [])];
  const codTotal = total + (cod?.fee ?? 0);
  const [method, setMethod] = useState<string>(methods[0]?.key ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const { clear } = useCart();
  const router = useRouter();
  const [opening, setOpening] = useState(false);
  const busy = pending || opening;

  function done() {
    clearCheckoutDetails(); // the order is placed: nothing to come back to
    // Buy now: only that item is done; the cart stays as it was
    if (buyNow) clearBuyNow();
    else {
      clear();
      try {
        localStorage.removeItem(COUPON_KEY);
      } catch {}
    }
    const q = new URLSearchParams({ ...(buyNow ? { buy: "now" } : {}), ...(orderKey ? { key: orderKey } : {}) });
    router.push(`/order/success/${orderId}${q.size ? `?${q}` : ""}`);
  }

  async function payOnline() {
    const r = await startOnlinePayment(orderId, orderKey);
    if (r.error) return setError(r.error);
    if (r.paid) return done();
    if (!window.Razorpay) return setError("The payment window is still loading. Please try again in a moment.");
    const rzp = new window.Razorpay({
      ...r.payment,
      name: site.name,
      theme: { color: "#6e1f2a" },
      timeout: 15 * 60, // the items are kept for the customer a little longer than this
      handler: async (resp: Record<string, string>) => {
        const body = JSON.stringify(resp);
        // The payment is done: try a few times before asking the customer to contact us (the webhook confirms it too)
        for (let i = 0; i < 3; i++) {
          const v = await fetch("/api/checkout/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body }).catch(() => null);
          if (v?.ok) return done();
          if (v && v.status < 500) {
            setOpening(false);
            return setError((await v.json().catch(() => null))?.error ?? "Payment could not be verified. Please contact us.");
          }
          await new Promise((ok) => setTimeout(ok, 1500));
        }
        setOpening(false);
        setError("Your payment went through but we couldn't confirm it yet. Please don't pay again; contact us if you get no confirmation in 10 minutes.");
      },
      modal: { ondismiss: () => setOpening(false), confirm_close: true },
    });
    setOpening(true);
    rzp.open();
  }

  if (!methods.length)
    return (
      <div className="card p-6 md:p-8">
        <h2 className="font-display text-2xl">Payment isn&apos;t available right now</h2>
        <p className="mt-3 text-sm text-muted">Your order is saved. Please contact us to complete it.</p>
        <a href={whatsappLink(undefined, "Hi, I'd like to complete my order.")} target="_blank" rel="noopener noreferrer" className="btn-primary mt-6">
          WhatsApp us
        </a>
      </div>
    );

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        start(async () => {
          if (method === "online") return payOnline();
          const r = method === "cod" ? await placeCodOrder(orderId, orderKey) : await payTestOrder(orderId, method, orderKey);
          if (r.error) return setError(r.error);
          done();
        });
      }}
      className="card p-6 md:p-8"
    >
      {online === "razorpay" && <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="afterInteractive" />}
      <h2 className="font-display text-2xl">Choose how to pay</h2>
      <div role="radiogroup" aria-label="Payment method" className={`mt-6 grid gap-3 sm:grid-cols-2 ${methods.length === 4 ? "lg:grid-cols-4" : methods.length === 3 ? "lg:grid-cols-3" : ""}`}>
        {methods.map((m) => (
          <label
            key={m.key}
            className="flex cursor-pointer items-center gap-3 border border-sand bg-white p-4 transition-colors has-[:checked]:border-maroon has-[:checked]:bg-maroon/[0.03]"
          >
            <input type="radio" name="method" value={m.key} checked={method === m.key} onChange={() => setMethod(m.key)} className="sr-only" />
            <m.icon size={20} strokeWidth={1.4} className={method === m.key ? "text-maroon" : "text-muted"} aria-hidden />
            <span>
              <span className="block text-sm font-medium">{m.label}</span>
              <span className="block text-xs text-muted">{m.hint}</span>
            </span>
          </label>
        ))}
      </div>

      <div className="mt-6 space-y-4">
        {method === "upi" && (
          <label className="block">
            <span className="mb-1.5 block text-xs text-muted">UPI ID</span>
            <input name="upi" required placeholder="name@okbank" autoComplete="off" pattern="[\w.\-]+@[\w]+" title="Like name@okbank" />
          </label>
        )}
        {method === "card" && (
          <>
            <label className="block">
              <span className="mb-1.5 block text-xs text-muted">Card number</span>
              <input name="card" required inputMode="numeric" autoComplete="cc-number" placeholder="4111 1111 1111 1111" pattern="[\d ]{12,23}" />
            </label>
            <div className="grid grid-cols-2 gap-4">
              <label className="block">
                <span className="mb-1.5 block text-xs text-muted">Expiry (MM/YY)</span>
                <input name="exp" required autoComplete="cc-exp" placeholder="12/28" pattern="\d{2}/\d{2}" />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs text-muted">CVV</span>
                <input name="cvv" required inputMode="numeric" autoComplete="cc-csc" placeholder="123" pattern="\d{3,4}" />
              </label>
            </div>
            <label className="block">
              <span className="mb-1.5 block text-xs text-muted">Name on card</span>
              <input name="cardname" required autoComplete="cc-name" />
            </label>
          </>
        )}
        {method === "cod" && (
          <div className="bg-cream p-5 text-sm leading-relaxed">
            <p className="font-medium">Pay {formatINR(codTotal)} in cash when India Post delivers your order.</p>
            <p className="mt-1 text-muted">
              {cod?.fee ? `Includes a cash on delivery charge of ${formatINR(cod.fee)}. ` : ""}Please keep the exact amount ready. Your order is confirmed straight away.
            </p>
          </div>
        )}
        {method === "netbanking" && (
          <label className="block">
            <span className="mb-1.5 block text-xs text-muted">Your bank</span>
            <select name="bank" required defaultValue="">
              <option value="" disabled>
                Choose a bank
              </option>
              {BANKS.map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
          </label>
        )}
      </div>

      <p hidden={online !== "test" || method === "cod"} className="mt-6 flex gap-2 border border-gold/60 bg-gold-light/30 p-4 text-xs leading-relaxed">
        <ShieldCheck size={16} className="shrink-0 text-gold" aria-hidden />
        Test payment: no money is taken. Real payments by Razorpay (UPI, cards, net banking) start once the shop&apos;s Razorpay account is connected.
      </p>
      {error && (
        <p role="alert" className="mt-4 text-sm text-sale">
          {error}
        </p>
      )}
      <button type="submit" disabled={busy} className="btn-primary mt-6 w-full">
        <Lock size={14} aria-hidden />{" "}
        {busy
          ? method === "cod"
            ? "Placing your order…"
            : "Processing payment…"
          : method === "cod"
            ? `Place order · pay ${formatINR(codTotal)} on delivery`
            : `Pay ${formatINR(total)}`}
      </button>
    </form>
  );
}
