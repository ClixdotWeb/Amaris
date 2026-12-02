"use server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/lib/db";
import { startSession } from "@/lib/auth";
import { clientIp } from "@/lib/clientIp";
import { fingerprint, readResetToken } from "@/lib/customer/tokens";
import { DUMMY_HASH, hashPassword, verifyPassword } from "@/lib/passwords";
import { clearFailures, isBlocked, rateLimit, recordFailure } from "@/lib/admin/rateLimit";
import { notify } from "@/lib/notifications";
import { emailReady } from "@/lib/notifications/config";
import { indianPhone } from "@/lib/notifications/phone";
import { site } from "@/config/site";

export type AuthState = { error?: string; message?: string } | undefined;

const safeNext = (n: FormDataEntryValue | null) => {
  const s = typeof n === "string" ? n : "";
  // Browsers read "\" as "/", so "/\evil.com" is an outside address too
  return /^\/(?!\/)/.test(s) && !s.includes("\\") && !/^\/(login|signup)\b/.test(s) ? s : "/account";
};

const email = z.string().trim().toLowerCase().email("Enter a valid email address.").max(200);
const password = z.string().min(8, "Password must be at least 8 characters.").max(200);
const WINDOW = 15 * 60;
const TOO_MANY = "Too many tries. Please wait 15 minutes and try again.";

export async function login(_: AuthState, form: FormData): Promise<AuthState> {
  const parsed = z.object({ email, password: z.string().min(1).max(200) }).safeParse({ email: form.get("email"), password: form.get("password") });
  if (!parsed.success) return { error: "Incorrect email or password." };
  const ip = await clientIp();
  const keys = [`login-ip:${ip}`, `login:${ip}:${parsed.data.email}`];
  if (!isBlocked(keys[0], 30).ok || !isBlocked(keys[1], 6).ok) return { error: TOO_MANY };

  const account = await db.accounts.byEmail(parsed.data.email);
  const ok = await verifyPassword(parsed.data.password, account?.password_hash ?? DUMMY_HASH);
  if (!account?.password_hash || !ok) {
    keys.forEach((k) => recordFailure(k, WINDOW));
    return { error: "Incorrect email or password." };
  }
  if (account.is_blocked) return { error: "This account is closed. Please contact us." };
  clearFailures(keys[1]);
  await startSession(account.id, account.password_hash);
  redirect(safeNext(form.get("next")));
}

export async function signup(_: AuthState, form: FormData): Promise<AuthState> {
  const parsed = z
    .object({
      full_name: z.string().trim().min(2, "Enter your name.").max(100),
      phone: z.string().trim().min(7, "Enter your mobile number.").max(20),
      email,
      password,
    })
    .safeParse({ full_name: form.get("full_name"), phone: form.get("phone"), email: form.get("email"), password: form.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  if (!rateLimit(`signup:${await clientIp()}`, 10, 3600).ok) return { error: "Too many accounts from this connection. Please try again later." };

  const { password: pw, ...rest } = parsed.data;
  const hash = await hashPassword(pw);
  const r = await db.accounts.create({ ...rest, phone: indianPhone(rest.phone) ?? rest.phone, password_hash: hash });
  if (!r.ok) return { error: r.error };
  await startSession(r.id, hash);
  // Confirming the email shows earlier guest orders in the account; everything else works without it
  notify.signup(r.id, rest.email);
  redirect(safeNext(form.get("next")));
}

export async function requestPasswordReset(_: AuthState, form: FormData): Promise<AuthState> {
  const parsed = email.safeParse(form.get("email"));
  if (!parsed.success) return { error: "Enter a valid email address." };
  if (process.env.NODE_ENV === "production" && !emailReady())
    return { error: `Password reset by email isn't available right now. Please contact us at ${site.phones[0]}.` };
  if (!rateLimit(`reset-ip:${await clientIp()}`, 10, 3600).ok) return { error: "Too many tries. Please try again later." };
  // Same answer whether or not the account exists
  if (rateLimit(`reset:${parsed.data}`, 3, 3600).ok) {
    const a = await db.accounts.byEmail(parsed.data);
    if (a?.password_hash && !a.is_blocked) notify.passwordReset(a.id, a.email);
  }
  return { message: "If an account exists for that email, a reset link has been sent. It works for 1 hour." };
}

export async function updatePassword(_: AuthState, form: FormData): Promise<AuthState> {
  const token = readResetToken(String(form.get("token") ?? ""));
  const account = token ? await db.accounts.byId(token.id) : null;
  if (!token || !account || account.is_blocked || fingerprint(account.password_hash) !== token.v)
    return { error: "This link has expired or was already used. Please ask for a new one." };
  const parsed = password.safeParse(form.get("password"));
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const hash = await hashPassword(parsed.data);
  await db.accounts.resetPassword(account.id, hash);
  await startSession(account.id, hash);
  redirect("/account");
}
