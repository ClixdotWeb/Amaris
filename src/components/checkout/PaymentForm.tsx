"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Script from "next/script";
import { Banknote, Building2, CreditCard, Lock, ShieldCheck, Smartphone } from "lucide-react";
import { checkOnlinePayment, payTestOrder, placeCodOrder, startOnlinePayment } from "@/app/(shop)/checkout/pay/actions";
import { useCart } from "@/components/cart/CartProvider";
import { COUPON_KEY } from "@/components/cart/CouponBox";
import { formatINR } from "@/lib/format";
import { whatsappLink } from "@/config/site";
import { clearBuyNow, clearCheckoutDetails } from "./useCheckoutItems";

const METHODS = [
  { key: "upi", label: "UPI", hint: "Google Pay, PhonePe, Paytm", icon: Smartphone },
  { key: "card", label: "Card", hint: "Debit or credit card", icon: CreditCard },
  { key: "netbanking", label: "Net banking", hint: "All major banks", icon: Building2 },
  { key: "cod", label: "Cash on delivery", hint: "Pay when it arrives", icon: Banknote },
] as const;
const BANKS = ["State Bank of India", "Federal Bank", "South Indian Bank", "HDFC Bank", "ICICI Bank", "Canara Bank", "Axis Bank"];

/** Cashfree's browser SDK (https://sdk.cashfree.com/js/v3/cashfree.js), as its docs describe it. */
type CashfreeResult = { error?: { message?: string } | boolean; redirect?: boolean; paymentDetails?: { paymentMessage?: string } };
declare global {
  interface Window {
    Cashfree?: (o: { mode: "sandbox" | "production" }) => { checkout: (o: { paymentSessionId: string; redirectTarget: "_modal" | "_self" }) => Promise<CashfreeResult> };
  }
}

/** Cashfree shows its own choice of UPI, card and net banking, so the shop offers it as one option. */
const ONLINE = { key: "online", label: "Pay online", hint: "UPI, cards, net banking", icon: CreditCard } as const;
const COD = METHODS[3];

/**
 * Payment step: Cashfree (when its keys are set) and / or cash on delivery. On the local development store online
 * payment is a test: nothing is charged, the order is marked paid exactly as Cashfree's confirmation would.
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
  online: "cashfree" | "test" | null;
}) {
  const methods = [...(online === "test" ? METHODS.slice(0, 3) : online === "cashfree" ? [ONLINE] : []), ...(cod ? [COD] : [])];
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
    if (!r.payment) return setError("Could not start the payment. Please try again in a moment.");
    if (!window.Cashfree) return setError("The payment window is still loading. Please try again in a moment.");
    setOpening(true);
    try {
      // Popup over this page. If it can't open here (some in-app browsers), Cashfree redirects and the customer comes
      // back to /checkout/pay/<id>?cf_return=1, where the server checks the payment.
      const result = await window.Cashfree({ mode: r.payment.mode }).checkout({ paymentSessionId: r.payment.sessionId, redirectTarget: "_modal" });
      if (result.redirect) return;
      // Whatever the window says, only the server's check with Cashfree counts. A few tries: it can take a moment.
      for (let i = 0; i < 4; i++) {
        const v = await checkOnlinePayment(orderId, orderKey);
        if (v.paid) return done();
        if (v.error) return setError(v.error);
        if (!result.paymentDetails) break; // closed without paying: nothing to wait for
        await new Promise((ok) => setTimeout(ok, 2000));
      }
      setError(
        result.paymentDetails
          ? "We haven't received the payment confirmation yet. Please don't pay again: if the money left your account, the order is confirmed automatically within a few minutes."
          : "The payment wasn't completed. You can try again.",
      );
    } finally {
      setOpening(false);
    }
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
      {online === "cashfree" && <Script src="https://sdk.cashfree.com/js/v3/cashfree.js" strategy="afterInteractive" />}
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
        Test payment: no money is taken. Real payments by Cashfree (UPI, cards, net banking) start once the shop&apos;s Cashfree account is connected.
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
