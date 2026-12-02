import type { CartItem } from "./CartProvider";

/**
 * Keeps a copy of the cart on the server for the one reminder (signed-in customers, or guests who typed an email or
 * phone at checkout; nothing is kept for anyone else). Never gets in the customer's way: errors are ignored.
 */
export function saveCart(items: CartItem[], contact: { email?: string; phone?: string; whatsappConsent?: boolean } = {}) {
  void fetch("/api/cart", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    keepalive: true,
    body: JSON.stringify({
      items: items.map(({ productId, quantity, size, colour, lengthMetres, stitching, sizing }) => ({ productId, quantity, size, colour, lengthMetres, stitching, sizing })),
      ...contact,
    }),
  }).catch(() => {});
}
