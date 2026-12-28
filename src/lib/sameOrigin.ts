import "server-only";

/**
 * For JSON routes the shop's own pages call (checkout, saved cart): refuses requests another website could make
 * with the visitor's cookies.
 *   - The body must be sent as application/json. A plain HTML form on another site can't do that, and a script there
 *     can't either without the browser asking this site first (which it refuses).
 *   - When the browser says where the request comes from (Origin), it must be this site.
 * Server Actions get the same Origin check from Next.js itself.
 */
export function fromOwnSite(req: Request): boolean {
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") return false;
  const origin = req.headers.get("origin");
  if (!origin) return true; // not sent by a browser's cross-site request (browsers always send it on those)
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0].trim().toLowerCase();
  try {
    return !!host && new URL(origin).host.toLowerCase() === host;
  } catch {
    return false;
  }
}
