"use server";
import { cookies } from "next/headers";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin/guard";
import { hashPassword, MIN_PASSWORD } from "@/lib/admin/accounts";
import { ADMIN_COOKIE, ADMIN_SESSION_HOURS, createSessionToken } from "@/lib/admin/session";
import { clearFailures, isBlocked, recordFailure } from "@/lib/admin/rateLimit";
import { verifyPassword } from "@/lib/passwords";
import { logActivity } from "@/lib/admin/activity";
import { db } from "@/lib/db";
import type { ActionResult } from "@/components/admin/ConfirmButton";

export type AddAdminState = { ok?: string; error?: string; fieldErrors?: Partial<Record<"full_name" | "email" | "password", string>> } | undefined;

const addSchema = z.object({
  full_name: z.string().trim().min(2, "Enter their name.").max(100),
  email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(200),
  password: z.string().min(MIN_PASSWORD, `At least ${MIN_PASSWORD} characters.`).max(200),
});

/** Add an admin with a starting password (shared with them in person or by phone). */
export async function addAdmin(_: AddAdminState, form: FormData): Promise<AddAdminState> {
  const me = await requireAdmin("/admin/users");
  const parsed = addSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) {
    const fieldErrors: NonNullable<AddAdminState>["fieldErrors"] = {};
    for (const i of parsed.error.issues) fieldErrors[i.path[0] as "full_name" | "email" | "password"] ??= i.message;
    return { error: "Check the highlighted fields.", fieldErrors };
  }
  const { full_name, email, password } = parsed.data;
  const result = await db.admins.add({ full_name, email, password_hash: await hashPassword(password), created_by: me.email });
  if (!result.ok) return { error: result.error, fieldErrors: { email: result.error } };

  await logActivity(me, { action: "admin.add", entity_type: "admin", entity_id: result.id, summary: `Added admin ${email}` });
  return { ok: `${full_name} can now sign in as an admin.` };
}

/** Remove another admin. You can't remove yourself or the last admin. */
export async function removeAdmin(_: ActionResult, form: FormData): Promise<ActionResult> {
  const me = await requireAdmin("/admin/users");
  const id = z.string().uuid().safeParse(form.get("id"));
  if (!id.success) return { error: "Admin not found." };
  const target = (await db.admins.list()).find((a) => a.id === id.data);
  if (!target) return { error: "Admin not found." };
  if (target.email === me.email) return { error: "You can't remove your own account. Ask another admin." };

  const result = await db.admins.remove(id.data);
  if (!result.ok) return { error: result.error };
  await logActivity(me, { action: "admin.remove", entity_type: "admin", entity_id: id.data, summary: `Removed admin ${target.email}` });
  return { ok: `${target.email} can no longer sign in.` };
}

export type ChangePasswordState = { ok?: string; error?: string } | undefined;

const passwordSchema = z
  .object({
    current: z.string().min(1, "Enter your current password.").max(200),
    password: z.string().min(MIN_PASSWORD, `The new password needs at least ${MIN_PASSWORD} characters.`).max(200),
    confirm: z.string().max(200),
  })
  .refine((v) => v.password === v.confirm, { message: "The new passwords don't match." })
  .refine((v) => v.password !== v.current, { message: "Choose a password different from the current one." });

/** Wrong current passwords allowed per 15 minutes, per admin. */
const MAX_WRONG = 5;

/**
 * The signed-in admin changes their own password. The current password is required. Every other session of this
 * admin ends (sessions carry a fingerprint of the password); this browser gets a fresh session and stays signed in.
 */
export async function changeMyPassword(_: ChangePasswordState, form: FormData): Promise<ChangePasswordState> {
  const me = await requireAdmin("/admin/users");
  const key = `admin-password:${me.email}`;
  if (!isBlocked(key, MAX_WRONG).ok) return { error: "Too many wrong passwords. Try again in 15 minutes." };
  const parsed = passwordSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const account = await db.admins.findByEmail(me.email);
  if (!account?.password_hash || !(await verifyPassword(parsed.data.current, account.password_hash))) {
    recordFailure(key, 15 * 60);
    return { error: "Your current password is not correct." };
  }
  clearFailures(key);
  const hash = await hashPassword(parsed.data.password);
  if (!(await db.admins.setPassword(account.id, hash))) return { error: "Your account could not be found." };
  (await cookies()).set(ADMIN_COOKIE, await createSessionToken(me.email, hash), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: ADMIN_SESSION_HOURS * 3600,
  });
  await logActivity(me, { action: "admin.password", entity_type: "admin", entity_id: account.id, summary: "Changed their password (other sessions signed out)" });
  return { ok: "Password changed. You stay signed in here; every other device was signed out." };
}
