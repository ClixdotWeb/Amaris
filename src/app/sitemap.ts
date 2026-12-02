import type { MetadataRoute } from "next";
import { site } from "@/config/site";
import { listCategories, listProducts } from "@/lib/data/products";
import { listCollections } from "@/lib/data/content";

export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [categories, collections, { products }] = await Promise.all([listCategories(), listCollections(), listProducts({ limit: 10_000 })]);
  const staticPaths = [
    "", "/new-arrivals", "/premium", "/hot-deals", "/collections", "/contact", "/track-order",
    "/policies/return-refund", "/policies/shipping", "/policies/privacy", "/policies/terms",
    ...categories.map((c) => `/shop/${c.slug}`),
    ...collections.map((c) => `/collections/${c.slug}`),
  ];
  return [
    ...staticPaths.map((p) => ({ url: `${site.url}${p}` })),
    ...products.map((p) => ({ url: `${site.url}/product/${p.slug}`, lastModified: p.updated_at })),
  ];
}
