import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { ADMIN_COOKIE, passwordFingerprint, verifySessionToken } from "./session";

export type Admin = { email: string };

/**
 * The logged-in admin, or null. The account must still exist with the same password it had at sign-in, so removing
 * an admin or changing their password ends their sessions at once. (Sessions from before this check have no
 * fingerprint and must sign in again.) Cached per request (layout + page + action share one check).
 */
export const getAdmin = cache(async (): Promise<Admin | null> => {
  const session = await verifySessionToken((await cookies()).get(ADMIN_COOKIE)?.value);
  if (!session?.v) return null;
  const account = await db.admins.findByEmail(session.email);
  if (!account?.password_hash || (await passwordFingerprint(account.password_hash)) !== session.v) return null;
  return { email: session.email };
});

/**
 * Call at the top of EVERY admin page, server action and route handler.
 * Middleware also checks, but this is the check that counts: it runs next to the data.
 * (scripts/check-admin-guards.mjs fails if an admin action or route forgets it.)
 */
export async function requireAdmin(next = "/admin"): Promise<Admin> {
  const admin = await getAdmin();
  if (!admin) redirect(`/admin/login?next=${encodeURIComponent(next)}`);
  return admin;
}
