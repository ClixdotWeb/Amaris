import { getUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/data/settings";
import { CheckoutSteps } from "@/components/checkout/CheckoutSteps";
import { CheckoutForm } from "@/components/checkout/CheckoutForm";
import { PageHeader } from "@/components/layout/PageHeader";

export const metadata = { title: "Checkout" };

export default async function CheckoutPage({ searchParams }: { searchParams: Promise<{ buy?: string }> }) {
  const buyNow = (await searchParams).buy === "now";
  const [user, settings] = await Promise.all([getUser(), getSettings()]);
  const addresses = user ? ((await db.accounts.byId(user.id))?.addresses ?? []) : [];

  return (
    <>
      <PageHeader title="Checkout" />
      <div className="container-x py-12">
        <div className="mb-10">
          <CheckoutSteps current={2} buyNow={buyNow} />
        </div>
        <CheckoutForm
          signedIn={!!user}
          buyNow={buyNow}
          email={user?.email ?? ""}
          savedAddresses={addresses}
          settings={{
            shipping_kerala_per_item: settings.shipping_kerala_per_item,
            shipping_india_per_item: settings.shipping_india_per_item,
            free_shipping_above: settings.free_shipping_above,
            international_rates: settings.international_rates,
          }}
        />
      </div>
    </>
  );
}
