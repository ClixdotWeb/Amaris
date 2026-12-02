import { PageHeader } from "@/components/layout/PageHeader";
import { validStopKey } from "@/lib/customer/tokens";
import { notifyStore } from "@/lib/notifications/store";
import { stopReminders } from "./actions";

export const metadata = { title: "Cart reminders", robots: { index: false }, referrer: "no-referrer" as const };

/** From the link in a cart reminder. A button, because some mail apps open every link by themselves. */
export default async function RemindersPage({ searchParams }: { searchParams: Promise<{ a?: string; k?: string }> }) {
  const { a = "", k = "" } = await searchParams;
  const valid = !!a && !!k && (await validStopKey(a, k));
  const stopped = valid && (await notifyStore.isOptedOut(a));
  return (
    <>
      <PageHeader title="Cart reminders" />
      <section className="container-x py-20 text-center">
        {!valid ? (
          <p>This link is not complete. Please open it from the email again.</p>
        ) : stopped ? (
          <p>You won&apos;t get cart reminders any more. Order updates still arrive.</p>
        ) : (
          <form action={stopReminders}>
            <input type="hidden" name="a" value={a} />
            <input type="hidden" name="k" value={k} />
            <p>Stop cart reminders to {a}?</p>
            <button type="submit" className="btn-primary mt-6">
              Stop reminders
            </button>
          </form>
        )}
      </section>
    </>
  );
}
