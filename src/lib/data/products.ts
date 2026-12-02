import "server-only";
import type { Category, ProductWithRelations } from "@/types";
import { db, type ShopProductFilter } from "@/lib/db";
import { matchVariant } from "@/lib/pricing";

export async function listProducts(f: ShopProductFilter = {}): Promise<{ products: ProductWithRelations[]; count: number }> {
  return db.shop.products(f);
}

export async function getProductBySlug(slug: string): Promise<ProductWithRelations | null> {
  return db.shop.productBySlug(slug);
}

export async function getCategoryBySlug(slug: string): Promise<Category | null> {
  return (await db.shop.categories()).find((c) => c.slug === slug) ?? null;
}

export async function listCategories(): Promise<Category[]> {
  return db.shop.categories();
}

/** Products by id, for server-side price recomputation at checkout. */
export async function getProductsByIds(ids: string[]): Promise<ProductWithRelations[]> {
  return db.shop.productsByIds(ids);
}

/**
 * Is this item in stock for the requested amount? Variants can be per size, per colour or per size × colour
 * (variant size "" = no size, colour null = no colour).
 */
export function isAvailable(
  p: ProductWithRelations,
  opts: { size?: string; colour?: string; quantity: number; lengthMetres?: number },
) {
  if (!p.is_active) return false;
  if (p.is_preorder || p.product_type === "custom_made") return true; // made to order
  const need = p.product_type === "running_material" ? (opts.lengthMetres ?? 0) * opts.quantity : opts.quantity;
  if (p.variants.length) {
    const bySize = p.variants.some((v) => v.size);
    const byColour = p.variants.some((v) => v.colour);
    if ((bySize && opts.size) || (byColour && opts.colour)) {
      const v = matchVariant(p.variants, opts);
      return !!v && v.stock_qty >= need;
    }
  }
  return p.stock_qty >= need;
}
