import "server-only";
import { randomUUID } from "node:crypto";
import { mockCategories, mockProducts, mockSettings } from "@/lib/data/mock";
import { productCode } from "@/lib/admin/productDisplay";
import { DEFAULT_HOME, DEFAULT_SIZE_CHART } from "@/lib/content/defaults";
import catalog from "@/lib/data/catalog.json";
import { STORE_SCHEMA, upgrade, type DevData } from "../dev/store";

/**
 * What a brand-new production database starts with: categories, shop settings, home page content and the size
 * chart. Never sample orders, customers or reviews (those are only in the local development store).
 *
 * SEED_CATALOG (read once, when the database is empty):
 *   off (default)  no products; they are added in the dashboard
 *   draft          the boutique's catalogue as hidden drafts with stock 0, to check, count and publish
 *   published      the same, live at once. Stock figures are placeholders (the catalogue has no real counts)
 */
export function initialStore(): DevData {
  const now = new Date().toISOString();
  const catId = new Map(mockCategories.map((c) => [c.id, randomUUID()]));
  const d = {
    version: 1,
    seeded_at: now,
    categories: mockCategories.map((c) => ({ ...c, id: catId.get(c.id)! })),
    products: [],
    variants: [],
    images: [],
    customers: [],
    orders: [],
    order_items: [],
    settings: { ...mockSettings },
    admins: [],
    activity: [],
    stock_movements: [],
    collections: [],
    size_charts: [{ id: randomUUID(), ...structuredClone(DEFAULT_SIZE_CHART) }],
    coupons: [],
    reviews: [],
    content: structuredClone(DEFAULT_HOME),
  } as unknown as DevData;

  const mode = process.env.SEED_CATALOG;
  if (mode === "draft" || mode === "published") {
    const tags = new Map((catalog as { slug: string; tags?: string[] }[]).map((c) => [c.slug, c.tags ?? []]));
    const live = mode === "published";
    for (const { category: _c, images, variants, ...p } of mockProducts) {
      void _c;
      const id = randomUUID();
      d.products.push({
        ...p,
        id,
        category_id: catId.get(p.category_id)!,
        sku: productCode(p.name),
        tags: tags.get(p.slug) ?? [],
        status: live ? "published" : "draft",
        is_active: live,
        stock_qty: live ? (variants.length ? variants.reduce((s, v) => s + v.stock_qty, 0) : p.stock_qty) : 0,
      });
      for (const v of variants) d.variants.push({ ...v, id: randomUUID(), product_id: id, stock_qty: live ? v.stock_qty : 0 });
      for (const i of images) d.images.push({ ...i, id: randomUUID(), product_id: id, public_id: null });
    }
  }
  upgrade(d); // fills in newer fields (sale price, flags…)
  if (d.schema !== STORE_SCHEMA) throw new Error("Starting data is out of date.");
  return d;
}
