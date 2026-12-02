import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** The Postgres queue. Runs only with TEST_DATABASE_URL (an empty, throw-away database). */
const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("Postgres message queue", () => {
  let s: import("@/lib/notifications/types").NotifyStore;
  let pool: () => import("pg").Pool;
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    s = (await import("@/lib/notifications/store.pg")).pgNotifyStore;
    pool = (await import("@/lib/db/pg/pool")).pool;
    await s.list({});
    await pool().query("TRUNCATE amaris_notifications, amaris_carts, amaris_optouts");
  });
  afterAll(() => pool().end());
  const row = (key: string, extra: object = {}) => ({ key, event: "test" as const, channel: "email" as const, audience: "admin" as const, recipient: "a@b.c", ...extra });

  it("adds each message once, also in parallel", async () => {
    const n = await Promise.all([...Array(10)].map(() => s.add([row("k1"), row("k2", { skip: "off", data: { text: "a\u0000\ud83d" } })])));
    expect(n.reduce((a, b) => a + b)).toBe(2);
    expect((await s.list({ status: "skipped" })).rows[0].error).toBe("off");
  });
  it("gives each message to one sender only", async () => {
    await s.add([...Array(40)].map((_, i) => row(`p${i}`)));
    const all = (await Promise.all([...Array(10)].map(() => s.claim(8)))).flat();
    expect(all).toHaveLength(41);
    expect(new Set(all.map((r) => r.id)).size).toBe(41);
    expect(all[0].attempts).toBe(1);
  });
  it("waits until not_before; finds interrupted ones; requeues only failed", async () => {
    await s.add([row("later", { not_before: new Date(Date.now() + 60_000).toISOString(), order_id: "o1" })]);
    expect(await s.claim(10)).toHaveLength(0);
    expect(await s.stale()).toHaveLength(0);
    await pool().query("UPDATE amaris_notifications SET locked_until = now() - interval '1 second' WHERE key = 'k1'");
    const st = await s.stale();
    expect(st.map((r) => r.key)).toEqual(["k1"]);
    expect(await s.requeue(st[0].id)).toBe(false);
    await s.update(st[0].id, { status: "failed", error: "x", provider_id: "w1" });
    expect((await s.byProviderId("w1"))!.error).toBe("x");
    expect(await s.requeue(st[0].id)).toBe(true);
    expect((await s.claim(10))[0].attempts).toBe(1);
    expect((await s.forOrder("o1"))[0].key).toBe("later");
  });
  it("carts: due once, closed by email, weekly limit, opt-out", async () => {
    const cart = (id: string, email: string) => ({ id, customer_id: null, email, phone: null, whatsapp_consent: false, items: [{ productId: "p", quantity: 1 }] });
    await s.saveCart(cart("c1", "x@y.z"));
    await s.saveCart(cart("c1", "x@y.z"));
    const due = () => s.dueCarts(new Date(Date.now() + 5000).toISOString(), new Date(0).toISOString());
    const c = (await due())[0];
    const marks = await Promise.all([...Array(5)].map(() => s.markReminded(c)));
    expect(marks.filter(Boolean)).toHaveLength(1);
    await s.saveCart(cart("c2", "x@y.z"));
    expect(await s.markReminded((await due())[0])).toBe(false);
    await s.saveCart(cart("c3", "q@y.z"));
    await s.closeCarts({ email: "q@y.z" });
    expect(await due()).toHaveLength(0);
    expect((await s.getCart("c3"))!.done_at).toBeTruthy();
    await s.optOut("x@y.z");
    await s.optOut("x@y.z");
    expect(await s.isOptedOut("x@y.z")).toBe(true);
    await s.optIn("x@y.z");
    expect(await s.isOptedOut("x@y.z")).toBe(false);
    await s.cleanup();
  });
});
