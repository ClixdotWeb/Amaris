import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { site } from "@/config/site";
import { indexableHost } from "@/lib/indexing";

/** Read per request: only the real domain may be indexed (see src/lib/indexing.ts); any other host blocks everything. */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const h = await headers();
  if (!indexableHost(h.get("x-forwarded-host") ?? h.get("host"))) return { rules: { userAgent: "*", disallow: "/" } };
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/admin", "/account", "/checkout", "/cart", "/api"] },
    sitemap: `${site.url}/sitemap.xml`,
  };
}
