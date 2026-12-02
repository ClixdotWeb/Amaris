"use client";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { DispatchType, ProductType, Sizing } from "@/types";
import { lineTotal } from "@/lib/pricing";
import { saveCart } from "./saveCart";

/**
 * Cart lives in localStorage. Prices here are for DISPLAY only —
 * the server re-prices everything in /api/checkout/create-order.
 */
export interface CartItem {
  key: string; // unique per product + options
  productId: string;
  slug: string;
  name: string;
  image: string | null;
  productType: ProductType;
  unitPrice: number; // paise
  quantity: number;
  /** In stock when added; checkout checks again */
  maxQuantity?: number;
  size?: string;
  colour?: string;
  lengthMetres?: number;
  stitching?: boolean;
  stitchingCharge?: number;
  sizing?: Sizing;
  dispatch: DispatchType;
}

interface CartContextValue {
  items: CartItem[];
  count: number;
  subtotal: number; // includes stitching
  stitchingTotal: number;
  add: (item: Omit<CartItem, "key">) => void;
  updateQuantity: (key: string, quantity: number) => void;
  remove: (key: string) => void;
  clear: () => void;
  ready: boolean;
}

/** Never more than was in stock, or 50 */
const cap = (n: number, max?: number) => Math.max(1, Math.min(n, max ?? 50, 50));

const STORAGE_KEY = "amaris_cart_v1";
const CartContext = createContext<CartContextValue | null>(null);

const keyFor = (i: Omit<CartItem, "key">) =>
  JSON.stringify([i.productId, i.size, i.colour, i.lengthMetres, i.stitching, i.sizing]);

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<CartItem[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) setItems(JSON.parse(saved));
    } catch {}
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch {}
  }, [items, ready]);

  // Changes are copied to the server for the cart reminder (it keeps nothing unless it knows who the customer is)
  const last = useRef<CartItem[] | null>(null);
  useEffect(() => {
    if (!ready) return;
    const before = last.current;
    last.current = items;
    if (!before && !items.length) return;
    const t = setTimeout(() => saveCart(items), 2000);
    return () => clearTimeout(t);
  }, [items, ready]);

  const value = useMemo<CartContextValue>(() => {
    const totals = items.map((i) => lineTotal(i));
    return {
      items,
      ready,
      count: items.reduce((n, i) => n + i.quantity, 0),
      subtotal: totals.reduce((s, t) => s + t.total, 0),
      stitchingTotal: totals.reduce((s, t) => s + t.stitching, 0),
      add: (item) =>
        setItems((prev) => {
          const key = keyFor(item);
          const existing = prev.find((p) => p.key === key);
          // Custom-measured items are never merged: each is its own garment
          if (existing && item.sizing?.mode !== "custom")
            return prev.map((p) => (p.key === key ? { ...p, ...item, key, quantity: cap(p.quantity + item.quantity, item.maxQuantity) } : p));
          return [...prev, { ...item, key: existing ? `${key}:${Date.now()}` : key }];
        }),
      updateQuantity: (key, quantity) =>
        setItems((prev) => prev.map((p) => (p.key === key ? { ...p, quantity: cap(quantity, p.maxQuantity) } : p))),
      remove: (key) => setItems((prev) => prev.filter((p) => p.key !== key)),
      clear: () => setItems([]),
    };
  }, [items, ready]);

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart must be used inside <CartProvider>");
  return ctx;
}
