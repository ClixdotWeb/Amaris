"use server";
import { redirect } from "next/navigation";
import { validStopKey } from "@/lib/customer/tokens";
import { notifyStore } from "@/lib/notifications/store";

export async function stopReminders(form: FormData) {
  const a = String(form.get("a") ?? "").slice(0, 200);
  const k = String(form.get("k") ?? "").slice(0, 64);
  if (a && k && (await validStopKey(a, k))) await notifyStore.optOut(a);
  redirect(`/reminders?a=${encodeURIComponent(a)}&k=${encodeURIComponent(k)}`);
}
