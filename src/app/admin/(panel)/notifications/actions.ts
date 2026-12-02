"use server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin/guard";
import { diffFields, logActivity } from "@/lib/admin/activity";
import { rateLimit } from "@/lib/admin/rateLimit";
import { getSettings } from "@/lib/data/settings";
import { db } from "@/lib/db";
import { indianPhone } from "@/lib/notifications/phone";
import { adminEmail, adminWhatsapp } from "@/lib/notifications/plan";
import { sendTest } from "@/lib/notifications/worker";

export type NotificationState = { ok?: string; error?: string } | undefined;

const schema = z.object({
  admin_email: z.string().trim().toLowerCase().email("Enter a valid admin email.").max(200).or(z.literal("")),
  admin_whatsapp: z
    .string()
    .trim()
    .max(30)
    .transform((s, ctx) => {
      if (!s) return null;
      const phone = indianPhone(s);
      if (!phone) ctx.addIssue({ code: "custom", message: "Enter a valid Indian mobile number for WhatsApp." });
      return phone;
    }),
  low_stock_threshold: z.coerce.number({ message: "Enter a number for low stock." }).int("Low stock must be a whole number.").min(0).max(1000),
});

export async function saveNotificationSettings(_: NotificationState, form: FormData): Promise<NotificationState> {
  const me = await requireAdmin("/admin/notifications");
  const parsed = schema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const current = await db.settings.get();
  const next = { ...current, ...parsed.data, admin_email: parsed.data.admin_email || null };
  await db.settings.save(next);
  const diff = diffFields(current, next, ["admin_email", "admin_whatsapp", "low_stock_threshold"]);
  if (Object.keys(diff).length) await logActivity(me, { action: "settings.update", entity_type: "settings", summary: "Changed notification settings", diff });
  return { ok: Object.keys(diff).length ? "Settings saved." : "No changes to save." };
}

/** Sends one real test message to the shop's own address / number. */
export async function sendTestNotification(_: NotificationState, form: FormData): Promise<NotificationState> {
  const me = await requireAdmin("/admin/notifications");
  const channel = form.get("channel") === "whatsapp" ? "whatsapp" : "email";
  const s = await getSettings();
  const to = channel === "email" ? adminEmail(s) : adminWhatsapp(s);
  if (!to) return { error: channel === "email" ? "Save an admin email first." : "Save an admin WhatsApp number first." };
  if (!rateLimit(`test-notification:${me.email}`, 10, 600).ok) return { error: "Too many tests. Please wait a few minutes." };
  const r = await sendTest(channel, to);
  if (!r.ok) return { error: r.error ?? "It could not be sent." };
  return { ok: channel === "email" ? `Sent to ${to}. Check the inbox and the spam folder.` : `WhatsApp accepted it for ${to}. The list below shows when it arrives.` };
}
