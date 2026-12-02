"use client";
import { useEffect } from "react";
import Link from "next/link";

/** Shown when a shop page fails to load. */
export default function ShopError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => console.error(error), [error]);
  return (
    <section className="container-x flex min-h-[60vh] flex-col items-center justify-center py-20 text-center">
      <p className="eyebrow">Sorry</p>
      <h1 className="mt-4 font-display text-5xl">Something went wrong</h1>
      <p className="mt-3 text-muted">Please try again. Your cart is safe.</p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <button type="button" onClick={reset} className="btn-primary">Try again</button>
        <Link href="/" className="btn-outline">Back to home</Link>
      </div>
      {error.digest && <p className="mt-6 text-xs text-muted">Reference: {error.digest}</p>}
    </section>
  );
}
