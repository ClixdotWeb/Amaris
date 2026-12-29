import { notFound, redirect } from "next/navigation";
import { getOrder } from "@/lib/data/orders";
import { TEST_PAYMENTS } from "@/lib/data/mode";
import { cashfreeConfig, cashfreeConfigured } from "@/lib/cashfree";
import { confirmFromCashfree } from "@/lib/payments";
import { PageHeader } from "@/components/layout/PageHeader";
import { CheckoutSteps } from "@/components/checkout/CheckoutSteps";
import { OrderSummary } from "@/components/checkout/OrderSummary";
import { PaymentForm } from "@/components/checkout/PaymentForm";
import { getSettings } from "@/lib/data/settings";
import { codAllowed } from "@/lib/cod";

export const metadata = { title: "Payment", robots: { index: false }, referrer: "no-referrer" as const };

/** Payment step: Cashfree or cash on delivery (a test payment on the local development store). */
export default async function PaymentPage({ params, searchParams }: { params: Promise<{ orderId: string }>; searchParams: Promise<{ buy?: string; key?: string; cf_return?: string }> }) {
  // key: from the "try the payment again" link, which may be opened on another device
  const { buy, key, cf_return } = await searchParams;
  const buyNow = buy === "now";
  const { orderId } = await params;
  let order = await getOrder(orderId, key);
  if (!order) notFound();
  // Back from Cashfree's page: ask Cashfree on the server (the return itself proves nothing)
  if (cf_return && order.status === "pending_payment" && order.gateway_order_ids?.length) {
    await confirmFromCashfree(order.id);
    order = (await getOrder(orderId, key)) ?? order;
  }
  const settings = await getSettings();
  const cod = codAllowed(settings, order);
  if (order.status === "cancelled") redirect("/cart");
  if (order.status !== "pending_payment") redirect(`/order/success/${order.id}${key ? `?key=${encodeURIComponent(key)}` : ""}`);
  return (
    <>
      <PageHeader title="Payment" crumb="Checkout" />
      <div className="container-x py-12">
        <CheckoutSteps current={3} buyNow={buyNow} />
        {(() => {
          const c = cashfreeConfig();
          return c.ok && c.env === "sandbox" ? (
            <p role="note" className="mx-auto mt-6 max-w-2xl border border-gold/60 bg-gold-light/30 p-3 text-center text-sm">
              Test mode: online payments on this site are tests and no real money is taken. Please contact the shop to pay for a real order.
            </p>
          ) : null;
        })()}
        <div className="mt-10 grid gap-8 lg:grid-cols-[1fr_420px] lg:gap-12">
          <PaymentForm orderId={order.id} orderKey={key} total={order.total} buyNow={buyNow} online={cashfreeConfigured() ? "cashfree" : TEST_PAYMENTS ? "test" : null} cod={cod.ok ? { fee: settings.cod_fee ?? 0 } : null} />
          <aside className="h-fit lg:sticky lg:top-32">
            <OrderSummary order={order} />
          </aside>
        </div>
      </div>
    </>
  );
}
