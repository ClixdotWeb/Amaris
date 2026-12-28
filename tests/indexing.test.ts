import { afterEach, describe, expect, it, vi } from "vitest";

/* H-6: search engines may index only the real domain, never the temporary Coolify (sslip.io) address. */

const reqHeaders = vi.hoisted(() => ({ value: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => reqHeaders.value, cookies: async () => ({ get: () => undefined, set: () => {} }) }));

const REAL = "https://amarisboutique.example";
const TEMP = "https://xz5gfahxtpoy8yyjexi0mqpb.2.31.76.33.sslip.io";

async function robotsFor(siteUrl: string, host: string, forwarded?: string) {
  vi.resetModules();
  process.env.NEXT_PUBLIC_SITE_URL = siteUrl;
  reqHeaders.value = new Headers({ host, ...(forwarded ? { "x-forwarded-host": forwarded } : {}) });
  const { default: robots } = await import("@/app/robots");
  return robots();
}
async function headerRulesFor(siteUrl: string) {
  vi.resetModules();
  process.env.NEXT_PUBLIC_SITE_URL = siteUrl;
  const { default: config } = await import("../next.config");
  return (await config.headers!()).filter((r) => r.headers.some((h) => h.key === "X-Robots-Tag"));
}
const blocksAll = (r: Awaited<ReturnType<typeof robotsFor>>) => {
  const rules = [r.rules].flat();
  return rules.some((x) => [x.disallow].flat().includes("/")) && !r.sitemap;
};

afterEach(() => vi.resetModules());

describe("H-6 robots.txt", () => {
  it("blocks everything on the temporary sslip.io address", async () => {
    expect(blocksAll(await robotsFor(TEMP, new URL(TEMP).host))).toBe(true);
  });
  it("blocks everything when the site URL is the real domain but the request came to another host", async () => {
    expect(blocksAll(await robotsFor(REAL, new URL(TEMP).host))).toBe(true);
    expect(blocksAll(await robotsFor(REAL, "10.0.1.5:3000", new URL(TEMP).host))).toBe(true);
  });
  it("allows the shop (not admin/account/checkout) on the real domain, behind the proxy too", async () => {
    for (const r of [await robotsFor(REAL, new URL(REAL).host), await robotsFor(REAL, "10.0.1.5:3000", new URL(REAL).host)]) {
      expect(blocksAll(r)).toBe(false);
      expect(r.sitemap).toBe(`${REAL}/sitemap.xml`);
      expect([r.rules].flat()[0].disallow).toEqual(expect.arrayContaining(["/admin", "/account", "/checkout"]));
    }
  });
});

describe("H-6 X-Robots-Tag header", () => {
  it("is noindex on every page while the site URL is temporary", async () => {
    const rules = await headerRulesFor(TEMP);
    expect(rules).toHaveLength(1);
    expect(rules[0].missing ?? []).toHaveLength(0);
    expect(rules[0].headers.find((h) => h.key === "X-Robots-Tag")!.value).toMatch(/noindex/);
  });
  it("with a real domain: noindex on every other host only", async () => {
    const [rule] = await headerRulesFor(REAL);
    expect(rule.missing).toEqual([{ type: "host", value: "amarisboutique\\.example" }]);
  });
});
