import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getUser } from "@/lib/auth";
import { clientIp } from "@/lib/clientIp";
import { fromOwnSite } from "@/lib/sameOrigin";
import { rateLimit } from "@/lib/admin/rateLimit";
import { CART_COOKIE, CART_COOKIE_DAYS, restoreCart, saveCart, saveCartSchema } from "@/lib/notifications/carts";

export const dynamic = "force-dynamic";

/** Copies the browser's cart for the one reminder (src/lib/notifications/carts.ts says when it is kept). */
export async function POST(req: Request) {
  if (!fromOwnSite(req)) return NextResponse.json({ ok: false }, { status: 403 });
  if (!rateLimit(`cart:${await clientIp()}`, 120, 600).ok) return NextResponse.json({ ok: false }, { status: 429 });
  const parsed = saveCartSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: false }, { status: 400 });
  const jar = await cookies();
  const id = await saveCart(jar.get(CART_COOKIE)?.value.slice(0, 64), parsed.data, await getUser());
  if (id) jar.set(CART_COOKIE, id, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: CART_COOKIE_DAYS * 86_400 });
  return NextResponse.json({ ok: true });
}

/** The items behind a reminder link. */
export async function GET(req: Request) {
  if (!rateLimit(`cart-restore:${await clientIp()}`, 30, 600).ok) return NextResponse.json({ items: [] }, { status: 429 });
  const items = await restoreCart((new URL(req.url).searchParams.get("restore") ?? "").slice(0, 100));
  return NextResponse.json({ items }, { headers: { "Cache-Control": "no-store" } });
}
