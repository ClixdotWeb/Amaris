"use client";
import { clearBuyNow, clearCheckoutDetails } from "@/components/checkout/useCheckoutItems";

/** Log out: the form posts to /auth/signout, and first forgets the checkout details typed in this tab (shared computers). */
export function SignOutForm({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <form
      method="post"
      action="/auth/signout"
      className={className}
      onSubmit={() => {
        clearCheckoutDetails();
        clearBuyNow();
      }}
    >
      {children}
    </form>
  );
}
