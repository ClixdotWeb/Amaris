"use client";
import { useActionState } from "react";
import { confirmCod, markOutForDelivery } from "./actions";
import { useActionToast } from "@/components/admin/Toaster";

export function OutForDeliveryButton({ orderId }: { orderId: string }) {
  const [state, action, pending] = useActionState(markOutForDelivery, undefined);
  useActionToast(state);
  return (
    <form action={action}>
      <input type="hidden" name="id" value={orderId} />
      <button type="submit" disabled={pending} className="btn-outline btn-sm w-full">
        {pending ? "Saving…" : "Mark out for delivery"}
      </button>
    </form>
  );
}

export function ConfirmCodButton({ orderId }: { orderId: string }) {
  const [state, action, pending] = useActionState(confirmCod, undefined);
  useActionToast(state);
  return (
    <form action={action}>
      <input type="hidden" name="id" value={orderId} />
      <button type="submit" disabled={pending} className="btn-outline btn-sm w-full">
        {pending ? "Saving…" : "Mark as confirmed by phone"}
      </button>
    </form>
  );
}
