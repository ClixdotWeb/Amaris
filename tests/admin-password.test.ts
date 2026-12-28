import { beforeEach, describe, expect, it, vi } from "vitest";

/* M-8: an admin changes their own password. Throw-away store (tests/setup.ts). */

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined),
    set: (n: string, v: string) => void jar.set(n, v),
    delete: (n: string) => void jar.delete(n),
  }),
}));

import { db } from "@/lib/db";
import { mutateStore } from "@/lib/db/store";
import { hashPassword, verifyPassword } from "@/lib/passwords";
import { ADMIN_COOKIE, createSessionToken } from "@/lib/admin/session";
import { getAdmin } from "@/lib/admin/guard";
import { changeMyPassword } from "@/app/admin/(panel)/users/actions";

const EMAIL = "owner@example.com";
const OLD = "old-password-123";
const hashOf = async () => (await db.admins.findByEmail(EMAIL))!.password_hash;
const form = (current: string, password: string, confirm = password) => {
  const f = new FormData();
  f.set("current", current);
  f.set("password", password);
  f.set("confirm", confirm);
  return f;
};

let otherSession = "";
beforeEach(async () => {
  jar.clear();
  await mutateStore((d) => void (d.admins = d.admins.filter((a) => a.email !== EMAIL)));
  const hash = await hashPassword(OLD);
  const r = await db.admins.add({ email: EMAIL, full_name: "Owner", password_hash: hash, created_by: null });
  if (!r.ok) throw new Error(r.error);
  otherSession = await createSessionToken(EMAIL, hash); // e.g. a phone that is still signed in
  jar.set(ADMIN_COOKIE, await createSessionToken(EMAIL, hash)); // this browser
});

describe("M-8 change my admin password", () => {
  it("needs the right current password", async () => {
    const before = await hashOf();
    expect(await changeMyPassword(undefined, form("wrong-password-1", "new-password-456"))).toMatchObject({ error: "Your current password is not correct." });
    expect(await hashOf()).toBe(before);
  });

  it("checks the new password: length, confirmation, different from the current one", async () => {
    expect((await changeMyPassword(undefined, form(OLD, "short")))?.error).toMatch(/at least 10/i);
    expect((await changeMyPassword(undefined, form(OLD, "new-password-456", "new-password-457")))?.error).toMatch(/don't match/);
    expect((await changeMyPassword(undefined, form(OLD, OLD)))?.error).toMatch(/different/);
  });

  it("changes it, keeps this browser signed in and ends every other session", async () => {
    const r = await changeMyPassword(undefined, form(OLD, "new-password-456"));
    expect(r?.ok).toMatch(/Password changed/);
    expect(await verifyPassword("new-password-456", await hashOf())).toBe(true);
    expect(await verifyPassword(OLD, await hashOf())).toBe(false);
    expect(await getAdmin()).toEqual({ email: EMAIL }); // this browser got a fresh session
    jar.set(ADMIN_COOKIE, otherSession);
    expect(await getAdmin()).toBeNull(); // the other device is signed out
  });

  it("stops guessing the current password after 5 wrong tries", async () => {
    for (let i = 0; i < 5; i++) await changeMyPassword(undefined, form(`wrong-password-${i}`, "new-password-456"));
    expect((await changeMyPassword(undefined, form(OLD, "new-password-456")))?.error).toMatch(/Too many wrong passwords/);
  });
});
