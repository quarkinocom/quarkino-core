import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * 🔴 Both processes refuse to start in production with test phone numbers:
 * the API at its env plugin, the worker in `main()` before any worker runs.
 */
vi.mock("../../src/worker/start.js", () => ({
  startWorker: vi.fn(async () => {
    throw new Error("the worker started");
  }),
}));

const { default: envPlugin } = await import("../../src/plugins/env.plugin.js");
const { main } = await import("../../src/worker.js");

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("SMS_TEST_NUMBERS at boot", () => {
  it("🔴 the API refuses to start in production with the list set", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SMS_TEST_NUMBERS", "+15550100001=123456");
    const app = Fastify();
    await expect(app.register(envPlugin).ready()).rejects.toThrow(/SMS_TEST_NUMBERS/);
    await app.close().catch(() => undefined);
  });

  it("the API starts outside production with the list set", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("SMS_TEST_NUMBERS", "+15550100001=123456");
    const app = Fastify();
    await app.register(envPlugin).ready();
    await app.close();
  });

  it("🔴 the worker refuses to start in production with the list set, before any worker runs", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SMS_TEST_NUMBERS", "+15550100001=123456");
    await expect(main()).rejects.toThrow(/SMS_TEST_NUMBERS/);
  });
});
