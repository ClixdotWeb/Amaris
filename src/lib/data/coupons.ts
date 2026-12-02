import "server-only";
import type { Coupon } from "@/types";
import { db } from "@/lib/db";

/** A coupon by its code (dashboard → Coupons). */
export async function findCoupon(code: string): Promise<Coupon | null> {
  const c = code.trim().toUpperCase();
  if (!c || c.length > 30) return null;
  return db.coupons.findByCode(c);
}
