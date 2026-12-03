import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/tests/**/*.test.ts"],
    // Graph tests open SQLite files and stdio MCP servers; keep them in one process each.
    pool: "forks",
    testTimeout: 30_000,
  },
});
