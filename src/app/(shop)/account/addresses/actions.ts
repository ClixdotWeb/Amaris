"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { addressSchema } from "@/lib/validation";

export async function saveAddress(_: unknown, form: FormData) {
  const user = await requireUser("/account/addresses");
  const parsed = addressSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid address" };
  const r = await db.accounts.saveAddress(user.id, { ...parsed.data, line2: parsed.data.line2 || null });
  if (!r.ok) return { error: r.error };
  revalidatePath("/account/addresses");
  return { ok: true };
}

export async function deleteAddress(form: FormData) {
  const user = await requireUser("/account/addresses");
  await db.accounts.removeAddress(user.id, String(form.get("id")));
  revalidatePath("/account/addresses");
}

export async function setDefaultAddress(form: FormData) {
  const user = await requireUser("/account/addresses");
  await db.accounts.setDefaultAddress(user.id, String(form.get("id")));
  revalidatePath("/account/addresses");
}
