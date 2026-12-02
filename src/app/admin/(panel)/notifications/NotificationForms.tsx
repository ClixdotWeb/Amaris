"use client";
import { useActionState } from "react";
import { saveNotificationSettings, sendTestNotification } from "./actions";
import { Field, FormSection } from "@/components/admin/ui";
import { useActionToast } from "@/components/admin/Toaster";

export function NotificationSettingsForm({ email, emailDefault, whatsapp, lowStock }: { email: string; emailDefault: string; whatsapp: string; lowStock: number }) {
  const [state, action, pending] = useActionState(saveNotificationSettings, undefined);
  useActionToast(state);
  return (
    <form action={action}>
      <FormSection title="Alerts to the shop" description="New orders, cancellations, low stock and payment problems.">
        <div className="grid gap-5 md:grid-cols-3">
          <Field label="Admin email" htmlFor="admin_email" hint={emailDefault ? `Empty = ${emailDefault}` : undefined}>
            <input id="admin_email" name="admin_email" type="email" defaultValue={email} aria-describedby={emailDefault ? "admin_email-hint" : undefined} />
          </Field>
          <Field label="Admin WhatsApp number" htmlFor="admin_whatsapp" hint="Indian mobile number. Empty = no WhatsApp alerts.">
            <input id="admin_whatsapp" name="admin_whatsapp" type="tel" defaultValue={whatsapp} placeholder="+91 98460 00000" aria-describedby="admin_whatsapp-hint" />
          </Field>
          <Field label="Low stock at or below" htmlFor="low_stock_threshold" hint="Pieces, or metres for running material.">
            <input id="low_stock_threshold" name="low_stock_threshold" type="number" min={0} max={1000} step={1} required defaultValue={lowStock} aria-describedby="low_stock_threshold-hint" />
          </Field>
        </div>
        <div>
          <button type="submit" className="btn-primary btn-sm" disabled={pending}>
            {pending ? "Saving…" : "Save"}
          </button>
        </div>
      </FormSection>
    </form>
  );
}

export function TestButton({ channel, label }: { channel: "email" | "whatsapp"; label: string }) {
  const [state, action, pending] = useActionState(sendTestNotification, undefined);
  useActionToast(state);
  return (
    <form action={action}>
      <input type="hidden" name="channel" value={channel} />
      <button type="submit" className="btn-outline btn-sm" disabled={pending}>
        {pending ? "Sending…" : label}
      </button>
    </form>
  );
}
