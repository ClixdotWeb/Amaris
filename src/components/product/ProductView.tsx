"use client";
import { createContext, useContext, useState } from "react";
import { formatINR } from "@/lib/format";

/** Shares the photo on show between the gallery and the purchase form (colour picker ↔ gallery). */
const Ctx = createContext<{ image: number; setImage: (i: number) => void; price: number | null; setPrice: (p: number | null) => void } | null>(null);

export function ProductView({ children }: { children: React.ReactNode }) {
  const [image, setImage] = useState(0);
  const [price, setPrice] = useState<number | null>(null);
  return <Ctx.Provider value={{ image, setImage, price, setPrice }}>{children}</Ctx.Provider>;
}

/** Tells the price at the top of the page which size / colour is chosen. */
export function useChosenPrice() {
  return useContext(Ctx)?.setPrice;
}

/** The price at the top of the product page: the chosen size / colour's own price, or the product's. */
export function ProductPrice({ price, compareAt, perMetre }: { price: number; compareAt: number | null; perMetre: boolean }) {
  const chosen = useContext(Ctx)?.price ?? price;
  // A variant with its own price isn't part of the sale
  const was = chosen === price ? compareAt : null;
  const off = was ? Math.round((1 - price / was) * 100) : 0;
  return (
    <>
      <span className={`text-2xl ${off ? "text-sale" : ""}`}>{formatINR(chosen)}</span>
      {perMetre && <span className="text-muted">per metre</span>}
      {was && (
        <>
          <s className="text-muted">{formatINR(was)}</s>
          <span className="bg-sale px-2 py-0.5 text-[11px] tracking-wider text-white uppercase">Save {off}%</span>
        </>
      )}
    </>
  );
}

/** Falls back to local state when used outside <ProductView>. */
export function useProductImage() {
  const ctx = useContext(Ctx);
  const [local, setLocal] = useState(0);
  return ctx ?? { image: local, setImage: setLocal };
}
