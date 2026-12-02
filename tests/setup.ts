import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vi } from "vitest";

// Never the real data: each test file works in its own empty folder
process.env.PROJECT_ROOT = process.cwd();
process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), "amaris-test-")));
fs.mkdirSync(".data", { recursive: true });
Object.assign(process.env, { ADMIN_SESSION_SECRET: "test-secret-0123456789abcdef-0123456789" });
if (!process.env.TEST_DATABASE_URL) process.env.DATA_BACKEND = "dev";

vi.mock("next/cache", () => ({ unstable_noStore: () => {}, revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, set: () => {} }) }));
