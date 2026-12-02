import "server-only";
import { db } from "@/lib/db";
import { DUMMY_HASH, hashPassword, verifyPassword } from "@/lib/passwords";
import type { AdminAccount } from "@/types";

/**
 * Admin accounts.
 * The FIRST admin is created at the first sign-in from ADMIN_EMAIL / ADMIN_PASSWORD (or DEV_ADMIN_…) in the environment,
 * and only while no admin exists. After that, admins add each other at /admin/users.
 */
export const MIN_PASSWORD = 10;
export { hashPassword };


const bootstrapEmail = () => (process.env.ADMIN_EMAIL || process.env.DEV_ADMIN_EMAIL || "").trim().toLowerCase();
const bootstrapPassword = () => process.env.ADMIN_PASSWORD || process.env.DEV_ADMIN_PASSWORD || "";

/** Can anyone sign in at all? (an admin exists, or the first one can be created from .env.local) */
export async function adminLoginConfigured() {
  return (await db.admins.count()) > 0 || (bootstrapEmail() !== "" && bootstrapPassword().length >= MIN_PASSWORD);
}

/** Creates the first admin from .env.local, only when there are no admins yet. */
async function ensureFirstAdmin() {
  if ((await db.admins.count()) > 0) return;
  if (!bootstrapEmail() || bootstrapPassword().length < MIN_PASSWORD) return;
  await db.admins.add({
    email: bootstrapEmail(),
    full_name: "Admin",
    password_hash: await hashPassword(bootstrapPassword()),
    created_by: null,
  });
}

/** The admin if the email + password are right, else null. */
export async function checkAdminCredentials(email: string, password: string): Promise<AdminAccount | null> {
  await ensureFirstAdmin();
  const admin = await db.admins.findByEmail(email);
  const ok = await verifyPassword(password, admin?.password_hash ?? DUMMY_HASH);
  if (!admin || !ok) return null;
  const { password_hash: _secret, ...account } = admin;
  void _secret;
  return account;
}

export async function isAdminEmail(email: string) {
  return (await db.admins.findByEmail(email)) !== null;
}
