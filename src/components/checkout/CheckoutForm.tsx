"use client";
import { useEffect, useRef, useState } from "react";
import { checkCoupon } from "@/app/(shop)/cart/actions";
import { DiscountLine } from "@/components/cart/CouponBox";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Lock } from "lucide-react";
import { CHECKOUT_DETAILS_KEY, useCheckoutItems } from "./useCheckoutItems";
import { CartLineItem } from "@/components/cart/CartLineItem";
import { AddressFields } from "./AddressFields";
import { formatINR } from "@/lib/format";
import { shippingFeeFor } from "@/lib/pricing";
import { CUSTOMS_NOTE, DELIVERY_AFTER_DISPATCH } from "@/config/shop";
import { readCouponCode } from "@/components/cart/CouponBox";
import { saveCart } from "@/components/cart/saveCart";
import { indianPhone } from "@/lib/notifications/phone";
import type { Address, ShippingAddress, ShopSettings } from "@/types";

const EMPTY: ShippingAddress = { full_name: "", phone: "", line1: "", line2: "", city: "", state: "", pincode: "", country: "IN" };

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section className="card p-6 md:p-8">
      <h2 className="mb-6 flex items-center gap-3 font-display text-2xl">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-maroon font-sans text-sm text-white">{n}</span>
        {title}
      </h2>
      {children}
    </section>
  );
}

export function CheckoutForm({
  email: initialEmail,
  savedAddresses,
  settings,
  signedIn = false,
  buyNow = false,
}: {
  email: string;
  savedAddresses: Address[];
  settings: Pick<ShopSettings, "shipping_kerala_per_item" | "shipping_india_per_item" | "free_shipping_above" | "international_rates">;
  /** Signed-in customers can save the address to their account */
  signedIn?: boolean;
  /** Checking out one item from "Buy now" (the cart is left alone) */
  buyNow?: boolean;
}) {
  const router = useRouter();
  const { items, subtotal, stitchingTotal, ready } = useCheckoutItems(buyNow);

  const first = savedAddresses[0];
  const [address, setAddress] = useState<ShippingAddress>(first ? { ...first, line2: first.line2 ?? "" } : EMPTY);
  const [email, setEmail] = useState(initialEmail);
  const [notes, setNotes] = useState("");
  const [saveAddress, setSaveAddress] = useState<boolean>(signedIn && !first);

  // Back from the payment page brings the customer here again: what they typed is kept for this tab (the two
  // confirmation ticks are asked again). Saved only after it was read back, so the empty start never overwrites it.
  // Only ever given back to the same person: the signed-in account, or a guest (never one account's details to another).
  const owner = signedIn ? initialEmail.trim().toLowerCase() : "guest";
  const [detailsLoaded, setDetailsLoaded] = useState(false);
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(CHECKOUT_DETAILS_KEY) ?? "null") as { owner?: string; address?: ShippingAddress; email?: string; notes?: string } | null;
      if (saved && saved.owner !== owner) {
        sessionStorage.removeItem(CHECKOUT_DETAILS_KEY);
        setDetailsLoaded(true);
        return;
      }
      if (saved?.address && typeof saved.address === "object") setAddress({ ...EMPTY, ...saved.address });
      if (typeof saved?.email === "string" && saved.email) setEmail(saved.email);
      if (typeof saved?.notes === "string") setNotes(saved.notes);
    } catch {}
    setDetailsLoaded(true);
  }, [owner]);
  useEffect(() => {
    if (!detailsLoaded) return;
    try {
      sessionStorage.setItem(CHECKOUT_DETAILS_KEY, JSON.stringify({ owner, address, email, notes }));
    } catch {}
  }, [detailsLoaded, owner, address, email, notes]);
  const [confirmedAddress, setConfirmedAddress] = useState(false);
  const [acceptedPolicies, setAcceptedPolicies] = useState(false);
  // Never ticked for the customer: they have to agree to WhatsApp messages themselves
  const [whatsappConsent, setWhatsappConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  // A second click in the same instant would pass `busy` (React hasn't re-rendered yet): a ref blocks it at once
  const sending = useRef(false);
  // One random id per checkout page; the server gives a repeated request with it the same order
  const attemptId = useRef("");
  const [error, setError] = useState<string | null>(null);

  // Coupon applied in the cart (checked again here; the server checks it once more when the order is saved)
  const [discount, setDiscount] = useState<{ code: string; amount: number; label: string } | null>(null);
  const itemsSubtotal = subtotal - stitchingTotal;
  useEffect(() => {
    const code = readCouponCode();
    if (!code) return setDiscount(null);
    checkCoupon(code, itemsSubtotal).then((r) => setDiscount(r.ok ? { code: r.code!, amount: r.discount, label: r.label } : null));
  }, [itemsSubtotal]);

  const whatsappOk = !!indianPhone(address.phone);
  // Keeps the cart so one reminder can be sent if the order isn't finished (said under the email field)
  useEffect(() => {
    if (!ready || !items.length || (!signedIn && !/^\S+@\S+\.\S+$/.test(email) && !indianPhone(address.phone))) return;
    const t = setTimeout(() => saveCart(items, { email, phone: address.phone, whatsappConsent }), 1500);
    return () => clearTimeout(t);
  }, [ready, items, email, address.phone, whatsappConsent, signedIn]);

  if (!ready) return null;
  if (!items.length)
    return (
      <div className="py-20 text-center">
        <p className="font-display text-3xl">{buyNow ? "Nothing to check out" : "Your cart is empty"}</p>
        <Link href="/" className="btn-primary mt-6">Continue shopping</Link>
      </div>
    );

  const itemCount = items.reduce((n, i) => n + i.quantity, 0);
  const shipping = shippingFeeFor(address, subtotal, itemCount, settings as ShopSettings);
  const international = address.country !== "IN";
  // India: the rate depends on the PIN code (Kerala or not), so wait for it before adding shipping
  const needsPin = !international && !/^[1-9]\d{5}$/.test(address.pincode.trim()) && !address.state.trim();
  const total = subtotal - (discount?.amount ?? 0) + (needsPin ? 0 : (shipping ?? 0));
  const hasMadeToOrder = items.some((i) => i.dispatch === "made_to_order");

  async function pay(e: React.FormEvent) {
    e.preventDefault();
    if (sending.current) return;
    setError(null);
    // Say exactly what is missing instead of a button that silently does nothing
    const missing: string[] = [];
    if (needsPin) missing.push("Enter your PIN code (or state) so we can work out delivery.");
    else if (shipping === null) missing.push("Sorry, we don't deliver to this country yet. Please contact us.");
    if (!confirmedAddress) missing.push("Tick the box to confirm your address, PIN code and phone number.");
    if (!acceptedPolicies) missing.push("Tick the box to agree to the Terms, Return & Refund and Shipping policies.");
    if (missing.length) {
      setError(missing.join(" "));
      return;
    }
    sending.current = true;
    setBusy(true);
    attemptId.current ||= Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    try {
      const res = await fetch("/api/checkout/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: items.map((i) => ({
            productId: i.productId,
            quantity: i.quantity,
            size: i.size,
            colour: i.colour,
            lengthMetres: i.lengthMetres,
            stitching: i.stitching,
            sizing: i.sizing,
          })),
          address,
          email,
          customerNotes: notes || undefined,
          couponCode: readCouponCode() ?? undefined,
          acceptedPolicies,
          confirmedAddress,
          saveAddress,
          whatsappConsent: whatsappOk && whatsappConsent,
          attemptId: attemptId.current,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.issues?.[0]?.message ?? data.error ?? "Something went wrong.");
      // Payment (Razorpay or cash on delivery) is the next page
      router.push(`/checkout/pay/${data.orderId}${buyNow ? "?buy=now" : ""}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={pay} className="grid gap-8 lg:grid-cols-[1fr_420px] lg:gap-12">
      <div className="space-y-6">
        <Step n={1} title="Contact">
          <label>
            <span className="mb-1.5 block text-xs text-muted">Email for order updates</span>
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            <span className="mt-1.5 block text-xs text-muted">For order updates, and one reminder if you don&apos;t finish your order.</span>
          </label>
        </Step>

        <Step n={2} title="Delivery address">
          {savedAddresses.length > 0 && (
            <fieldset className="mb-6 space-y-2">
              <legend>Saved addresses</legend>
              {savedAddresses.map((a) => (
                <label key={a.id} className="flex cursor-pointer gap-3 border border-sand p-3 text-sm has-[:checked]:border-maroon">
                  <input
                    type="radio"
                    name="saved-address"
                    onChange={() => setAddress({ ...a, line2: a.line2 ?? "" })}
                    defaultChecked={a.id === first?.id}
                  />
                  <span>
                    <span className="font-medium">{a.full_name}</span>, {a.line1}, {a.city} {a.pincode}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          <AddressFields
            value={address}
            onChange={setAddress}
            countries={Object.keys(settings.international_rates)}
          />
          <div className="mt-5 space-y-4">
            {whatsappOk && (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" checked={whatsappConsent} onChange={(e) => setWhatsappConsent(e.target.checked)} className="mt-0.5" />
                <span>
                  Send me order updates and cart reminders on WhatsApp ({indianPhone(address.phone)}). Reply STOP any time to stop.
                </span>
              </label>
            )}
            {signedIn && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={saveAddress} onChange={(e) => setSaveAddress(e.target.checked)} />
                Save this address to my account
              </label>
            )}
            <label>
              <span className="mb-1.5 block text-xs text-muted">Order notes (optional)</span>
              <textarea rows={2} value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} />
            </label>

            {/* Brief §6: ask the customer to verify address, PIN code and phone */}
            <label className="flex gap-3 border border-gold/60 bg-gold-light/30 p-4 text-sm">
              <input type="checkbox" checked={confirmedAddress} onChange={(e) => setConfirmedAddress(e.target.checked)} className="mt-0.5" />
              <span>
                I have checked my address, PIN code <strong>({address.pincode || "—"})</strong> and phone number{" "}
                <strong>({address.phone || "—"})</strong>. Wrong details can delay delivery.
              </span>
            </label>
          </div>
        </Step>
      </div>

      <aside className="h-fit space-y-5 lg:sticky lg:top-40">
        <section className="card p-6">
          <h2 className="font-display text-2xl">Order summary</h2>
          <ul className="mt-2">
            {items.map((i) => (
              <CartLineItem key={i.key} item={i} readOnly />
            ))}
          </ul>
          <dl className="mt-5 space-y-3 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted">Items</dt>
              <dd>{formatINR(subtotal - stitchingTotal)}</dd>
            </div>
            {stitchingTotal > 0 && (
              <div className="flex justify-between">
                <dt className="text-muted">Stitching</dt>
                <dd>{formatINR(stitchingTotal)}</dd>
              </div>
            )}
            {discount && <DiscountLine discount={discount} />}
            <div className="flex justify-between">
              <dt className="text-muted">Shipping {international ? "(courier)" : "(India Post)"}</dt>
              <dd>{needsPin ? <span className="text-muted">Enter PIN code</span> : shipping === null ? "Not available" : shipping === 0 ? "Free" : formatINR(shipping)}</dd>
            </div>
            <div className="flex items-baseline justify-between border-t border-sand pt-4">
              <dt className="text-base">Total</dt>
              <dd className="text-2xl font-medium">{formatINR(total)}</dd>
            </div>
          </dl>

          <div className="mt-5 space-y-2 bg-cream p-4 text-xs leading-relaxed text-muted">
            {hasMadeToOrder && <p className="text-ink">Some items are made to order and will be dispatched in 45–60 days.</p>}
            <p>
              Delivery after dispatch: Kerala {DELIVERY_AFTER_DISPATCH.kerala}, rest of India {DELIVERY_AFTER_DISPATCH.restOfIndia}
              {international && `, international ${DELIVERY_AFTER_DISPATCH.international.toLowerCase()}`}.
            </p>
            {international && <p>{CUSTOMS_NOTE}</p>}
          </div>

          {/* Brief §8: required consent */}
          <label className="mt-5 flex gap-3 text-sm">
            <input type="checkbox" checked={acceptedPolicies} onChange={(e) => setAcceptedPolicies(e.target.checked)} className="mt-0.5" />
            <span>
              I agree to the{" "}
              <Link href="/policies/terms" target="_blank" className="text-maroon underline">Terms</Link>,{" "}
              <Link href="/policies/return-refund" target="_blank" className="text-maroon underline">Return & Refund</Link> and{" "}
              <Link href="/policies/shipping" target="_blank" className="text-maroon underline">Shipping</Link> policies.
            </span>
          </label>

          {error && <p role="alert" className="mt-4 text-sm text-sale">{error}</p>}

          <button type="submit" disabled={busy} className="btn-primary mt-5 w-full">
            <Lock size={14} />
            {busy ? "Saving your order…" : "Continue to payment"}
          </button>
          <p className="mt-3 text-center text-xs text-muted">Secure payment by Razorpay · UPI, cards, net banking</p>
        </section>
      </aside>
    </form>
  );
}
