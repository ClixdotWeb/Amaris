"use client";
import { useActionState, useEffect, useRef } from "react";
import { changeMyPassword } from "./actions";
import { Field } from "@/components/admin/ui";
import { useActionToast } from "@/components/admin/Toaster";

/** The signed-in admin's own password. Other devices are signed out after a change. */
export function ChangePasswordForm() {
  const [state, action, pending] = useActionState(changeMyPassword, undefined);
  const form = useRef<HTMLFormElement>(null);
  useActionToast(state);
  useEffect(() => {
    if (state?.ok) form.current?.reset();
  }, [state]);

  return (
    <form ref={form} action={action} className="grid gap-4 md:grid-cols-3">
      <Field label="Current password" htmlFor="current">
        <input id="current" name="current" type="password" autoComplete="current-password" required />
      </Field>
      <Field label="New password" htmlFor="new-password" hint="At least 10 characters.">
        <input id="new-password" name="password" type="password" autoComplete="new-password" required minLength={10} aria-describedby="new-password-hint" />
      </Field>
      <Field label="New password again" htmlFor="confirm">
        <input id="confirm" name="confirm" type="password" autoComplete="new-password" required minLength={10} />
      </Field>
      <div className="md:col-span-3">
        <button type="submit" className="btn-primary btn-sm" disabled={pending}>
          {pending ? "Changing…" : "Change my password"}
        </button>
      </div>
    </form>
  );
}
