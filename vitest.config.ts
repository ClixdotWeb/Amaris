import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      // Next.js checks this import itself; in tests it is empty
      "server-only": path.resolve(__dirname, "tests/empty.ts"),
    },
  },
  test: { include: ["tests/**/*.test.ts"], setupFiles: ["tests/setup.ts"], pool: "forks", testTimeout: 20_000 },
});
