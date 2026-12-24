import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/**
 * The role editor's capabilities in the reader's language (#20 D14, D-012 G;
 * backlog 1474). A capability was a bare key; it now carries its name.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");

let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await resetDatabase();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  cookie = (await asAdmin(app)).cookie;
});

const PERSIAN = /[\u0600-\u06FF]/;
const get = (locale: string) =>
  app.inject({
    method: "GET",
    url: "/admin/roles/capabilities",
    headers: { cookie, "accept-language": locale },
  });

interface Capability {
  key: string;
  label: string;
  labelKey: string | null;
  owner: string;
}

describe("GET /admin/roles/capabilities — the capabilities by name", () => {
  it("🔴 L1 — every capability is named in Persian in fa and in English in en, with its key", async () => {
    const fa = await get("fa");
    expect(fa.statusCode).toBe(200);
    const capabilities: Capability[] = fa.json().capabilities;
    expect(capabilities.find((c) => c.key === "orders:manage")).toMatchObject({
      label: "مدیریت سفارش‌ها",
      labelKey: "commerce_capability.orders.manage",
      owner: "commerce",
    });
    for (const capability of capabilities) {
      expect(capability.labelKey, capability.key).not.toBeNull();
      expect(capability.label, capability.key).toMatch(PERSIAN);
    }
    const en = await get("en");
    expect(
      en.json().capabilities.find((c: Capability) => c.key === "settings:manage"),
    ).toMatchObject({ label: "Manage settings", labelKey: "kernel_capability.settings.manage" });
  });
});
