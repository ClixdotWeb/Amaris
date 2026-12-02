"use client";
import { useActionState } from "react";
import { resendNotification } from "@/app/admin/(panel)/orders/actions";
import { useActionToast } from "@/components/admin/Toaster";

export function ResendButton({ id }: { id: string }) {
  const [state, action, pending] = useActionState(resendNotification, undefined);
  useActionToast(state);
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <button type="submit" disabled={pending} className="text-xs text-maroon underline underline-offset-4">
        {pending ? "Sending…" : "Send again"}
      </button>
    </form>
  );
}
