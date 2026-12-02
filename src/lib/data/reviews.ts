import "server-only";
import type { Review } from "@/types";
import { db } from "@/lib/db";

/** Approved reviews for a product, newest first. */
export async function getReviews(productId: string): Promise<Review[]> {
  return db.shop.reviewsFor(productId);
}
