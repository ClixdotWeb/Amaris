import "server-only";
import { headers } from "next/headers";

/**
 * The visitor's address, for rate limits and the activity log. Proxies add to the END of X-Forwarded-For, so the
 * last entry is the one our own proxy saw; anything before it can be made up by the visitor.
 * TRUSTED_PROXIES = how many proxies are in front of the app (1 = Coolify's; 2 = e.g. Cloudflare + Coolify).
 */
export async function clientIp(): Promise<string> {
  const h = await headers();
  const list = (h.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const hops = Math.max(1, Number(process.env.TRUSTED_PROXIES) || 1);
  return list[Math.max(0, list.length - hops)] || h.get("x-real-ip") || "local";
}
