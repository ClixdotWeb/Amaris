/**
 * May search engines index this host? Only the real domain in NEXT_PUBLIC_SITE_URL, and only when that is not a
 * temporary address (Coolify's sslip.io / nip.io, localhost, a bare IP). Used by robots.txt and next.config.ts
 * (X-Robots-Tag), so the temporary address is never indexed, even after the real domain is added.
 * Plain module (no "server-only", no @/ imports): next.config.ts imports it.
 */
const TEMPORARY = /(^localhost$)|(\.sslip\.io$)|(\.nip\.io$)|(^\d{1,3}(\.\d{1,3}){3}$)|(^\[[\d:a-f]+\]$)/i;

const bare = (host: string) => host.trim().toLowerCase().replace(/:\d+$/, "");

/** The real domain's host name, or null while the site URL is missing or temporary. */
export function realSiteHost(siteUrl = process.env.NEXT_PUBLIC_SITE_URL): string | null {
  try {
    const host = bare(new URL(siteUrl ?? "").host);
    return host && !TEMPORARY.test(host) ? host : null;
  } catch {
    return null;
  }
}

/** Is a request to this host (X-Forwarded-Host or Host) on the real domain? */
export const indexableHost = (host: string | null | undefined) => {
  const real = realSiteHost();
  return !!real && !!host && bare(host.split(",")[0]) === real;
};
