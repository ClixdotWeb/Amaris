import type { NextConfig } from "next";
import { realSiteHost } from "./src/lib/indexing";

const prod = process.env.NODE_ENV === "production";
const cloudinary = "https://res.cloudinary.com https://api.cloudinary.com";
// Cashfree: the checkout script, its payment window (iframe) and the 3-D Secure / UPI pages it opens
const cashfree = "https://sdk.cashfree.com https://*.cashfree.com";
// Browser error reports go to the Sentry host in NEXT_PUBLIC_SENTRY_DSN (allowed only when it is set)
const sentry = (() => {
  try {
    return process.env.NEXT_PUBLIC_SENTRY_DSN ? ` ${new URL(process.env.NEXT_PUBLIC_SENTRY_DSN).origin}` : "";
  } catch {
    return "";
  }
})();

// Next.js and the theme use small inline scripts and styles, so 'unsafe-inline' stays; everything else is listed.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${prod ? "" : " 'unsafe-eval'"} https://sdk.cashfree.com`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: https://res.cloudinary.com ${cashfree}`,
  "media-src 'self' https://res.cloudinary.com",
  "font-src 'self' data:",
  `connect-src 'self' ${cloudinary} ${cashfree}${sentry}${prod ? "" : " ws:"}`,
  `frame-src ${cashfree} https://www.google.com https://maps.google.com`,
  "object-src 'none'",
  "base-uri 'self'",
  `form-action 'self' ${cashfree}`,
  "frame-ancestors 'self'",
].join("; ");

// Admin photos upload straight from the browser to Cloudinary, so Server Actions keep the default 1 MB body limit.
const nextConfig: NextConfig = {
  // npm run preview builds into its own folder so it never disturbs the running dev server
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // The Docker image runs only the files the server needs
  output: process.env.BUILD_STANDALONE === "1" ? "standalone" : undefined,
  poweredByHeader: false,
  async headers() {
    // Search engines: noindex everywhere except the real domain (none yet while the site URL is the temporary address)
    const real = realSiteHost();
    const noindex = {
      source: "/:path*",
      ...(real ? { missing: [{ type: "host" as const, value: real.replace(/\./g, "\\.") }] } : {}),
      headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
    };
    return [
      noindex,
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          // Browsers ignore this on plain http, so it only takes effect on the live https site
          ...(prod ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }] : []),
        ],
      },
    ];
  },
};

export default nextConfig;
