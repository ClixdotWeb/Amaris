"use client";

/** Last resort: the page frame itself failed. Plain HTML, because the site's styles may not be there. */
export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "Georgia, serif", textAlign: "center", padding: "20vh 1rem", color: "#2b2a2c", background: "#fbf7f0" }}>
        <h1>Something went wrong</h1>
        <p>Please try again in a moment.</p>
        <button type="button" onClick={reset} style={{ padding: "0.75rem 1.5rem", background: "#6e1f2a", color: "#fff", border: 0, cursor: "pointer" }}>
          Try again
        </button>
      </body>
    </html>
  );
}
