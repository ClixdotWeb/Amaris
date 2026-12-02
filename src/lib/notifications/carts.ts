import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/data/settings";
import type { CartItem } from "@/components/cart/CartProvider";
import { validCartKey } from "@/lib/customer/tokens";
import { dispatchTypeFor, stitchingChargeFor, unitPriceFor } from "@/lib/pricing";
import { sizingSchema } from "@/lib/validation";
import type { ShopUser } from "@/lib/auth";
import { indianPhone } from "./phone";
import { notifyStore } from "./store";

/** Which saved cart belongs to this browser. */
export const CART_COOKIE = "amaris_cart";
export const CART_COOKIE_DAYS = 30;

export const saveCartSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().uuid(),
        quantity: z.number().int().min(1).max(50),
        size: z.string().max(40).optional(),
        colour: z.string().max(80).optional(),
        lengthMetres: z.number().positive().max(100).optional(),
        stitching: z.boolean().optional(),
        sizing: sizingSchema.optional(),
      }),
    )
    .max(30),
  email: z.string().max(200).optional(),
  phone: z.string().max(30).optional(),
  whatsappConsent: z.boolean().optional(),
});
export type SaveCartInput = z.infer<typeof saveCartSchema>;

/**
 * Keeps the cart when we know who it belongs to: a signed-in customer, or a guest who typed an email or phone at
 * checkout. Returns the cart's id, or null when nothing was kept.
 */
export async function saveCart(cookieId: string | undefined, input: SaveCartInput, user: ShopUser | null): Promise<string | null> {
  const found = cookieId ? await notifyStore.getCart(cookieId) : null;
  // A cart that was ordered is finished; a cart of another account is left alone
  const have = found && !found.done_at && (!found.customer_id || found.customer_id === user?.id) ? found : null;
  const typed = z.string().trim().toLowerCase().email().safeParse(input.email);
  const email = user?.email ?? (typed.success ? typed.data : (have?.email ?? null));
  const phone = indianPhone(input.phone) ?? have?.phone ?? indianPhone(user?.phone);
  if (!email && !phone) return null;
  if (!input.items.length && !have) return null;
  const id = have?.id ?? randomUUID();
  await notifyStore.saveCart({
    id,
    customer_id: user?.id ?? null,
    email,
    phone,
    whatsapp_consent: input.whatsappConsent ?? have?.whatsapp_consent ?? false,
    items: input.items,
  });
  return id;
}

/** The cart behind a reminder link ("<id>.<key>"), with today's prices and only what is still sold. */
export async function restoreCart(token: string): Promise<Omit<CartItem, "key">[]> {
  const [id, key] = token.split(".");
  if (!id || !key || !(await validCartKey(id, key))) return [];
  const cart = await notifyStore.getCart(id);
  if (!cart || cart.done_at) return [];
  const settings = await getSettings();
  const products = new Map((await db.shop.productsByIds(cart.items.map((i) => i.productId))).map((p) => [p.id, p]));
  return cart.items.flatMap((i) => {
    const p = products.get(i.productId);
    if (!p) return [];
    const colour = p.colours?.find((c) => c.name === i.colour);
    const photo = p.images[colour?.image_index ?? 0] ?? p.images[0];
    return [
      {
        ...i,
        slug: p.slug,
        name: p.name,
        image: photo ? (photo.thumb_url ?? photo.url) : null,
        productType: p.product_type,
        unitPrice: unitPriceFor(p, { size: i.size, colour: i.colour }),
        stitchingCharge: i.stitching ? stitchingChargeFor(p, p.category.slug, settings) : undefined,
        dispatch: dispatchTypeFor(p, { stitching: i.stitching }),
      },
    ];
  });
}
