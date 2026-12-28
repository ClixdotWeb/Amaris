import { NextResponse, type NextRequest } from "next/server";
import { ADMIN_COOKIE, verifySessionToken } from "@/lib/admin/session";

const isAdminPath = (p: string) => p === "/admin" || p.startsWith("/admin/") || p.startsWith("/api/admin/");

/**
 * Admin area: needs a valid admin session (first check; every admin page, action and route checks again on the server).
 * Not cached, not indexed.
 */
async function adminGate(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const res =
    path === "/admin/login" || (await verifySessionToken(request.cookies.get(ADMIN_COOKIE)?.value))
      ? NextResponse.next()
      : path.startsWith("/api/")
        ? NextResponse.json({ error: "Not signed in." }, { status: 401 })
        : NextResponse.redirect(new URL(`/admin/login?next=${encodeURIComponent(path)}`, request.url));
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("X-Robots-Tag", "noindex, nofollow");
  return res;
}

/** Header telling the account area which page was asked for (set here on every request, so a visitor can't send their own). */
const ACCOUNT_PATH_HEADER = "x-amaris-account-path"; // read in src/app/(shop)/account/layout.tsx

export async function middleware(request: NextRequest) {
  if (isAdminPath(request.nextUrl.pathname)) return adminGate(request);
  if (request.nextUrl.pathname === "/account" || request.nextUrl.pathname.startsWith("/account/")) {
    const headers = new Headers(request.headers);
    headers.set(ACCOUNT_PATH_HEADER, request.nextUrl.pathname);
    return NextResponse.next({ request: { headers } });
  }
  return NextResponse.next(); // the shop checks the customer's session where it is needed (src/lib/auth.ts)
}

export const config = {
  matcher: ["/admin/:path*", "/api/admin/:path*", "/account", "/account/:path*"],
};
