import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { CUSTOMER_COOKIE, CUSTOMER_SESSION_DAYS, createCustomerToken, fingerprint, readCustomerToken } from "@/lib/customer/tokens";

export type ShopUser = { id: string; email: string; full_name: string; phone: string; email_verified_at: string | null };

/**
 * The signed-in customer, or null. Checked against the account on every request, so blocking a customer or
 * changing the password ends their sessions at once.
 */
export const getUser = cache(async (): Promise<ShopUser | null> => {
  const token = (await cookies()).get(CUSTOMER_COOKIE)?.value;
  if (!token) return null;
  const s = readCustomerToken(token);
  if (!s) return null;
  const a = await db.accounts.byId(s.id);
  if (!a || a.is_blocked || !a.password_hash || fingerprint(a.password_hash) !== s.v) return null;
  return { id: a.id, email: a.email, full_name: a.full_name, phone: a.phone, email_verified_at: a.email_verified_at };
});

export async function requireUser(next = "/account"): Promise<ShopUser> {
  const user = await getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  return user;
}

/** Starts a session (server actions only). */
export async function startSession(id: string, passwordHash: string) {
  (await cookies()).set(CUSTOMER_COOKIE, createCustomerToken(id, passwordHash), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: CUSTOMER_SESSION_DAYS * 86_400,
  });
}

// Admin login and checks: src/lib/admin/guard.ts (requireAdmin)
