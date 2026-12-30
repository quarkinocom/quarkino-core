import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");

/** The inbox channel the system makes carries a phrase, not a name somebody chose. */
const BASE = "/admin/notifications/channels";
let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(resetDatabase);

describe("GET /admin/notifications/channels/{id} — the name of the inbox channel the system made", () => {
  it("🔴 is said in the reader's language until somebody renames it", async () => {
    const { cookie } = await asAdmin(app);
    await prisma.notificationChannel.deleteMany({ where: { type: "INBOX" } });
    const { id } = await prisma.notificationChannel.create({
      data: { name: "In-app inbox", type: "INBOX", isDefault: true, isActive: true, config: {} },
    });
    const call = async (method: "GET" | "PATCH", url: string, language: string, payload?: object) =>
      (
        await app.inject({
          method,
          url,
          headers: { cookie, "accept-language": language },
          ...(payload ? { payload } : {}),
        })
      ).json();
    const stored = async () =>
      (await prisma.notificationChannel.findUniqueOrThrow({ where: { id } })).name;
    const persian = "صندوق پیام درون سایت";

    expect((await call("GET", `${BASE}/${id}`, "fa")).name).toBe(persian);
    expect((await call("GET", `${BASE}/${id}`, "en")).name).toBe("In-app inbox");
    const { channels } = await call("GET", BASE, "fa");
    expect(channels.find((one: { id: string }) => one.id === id).name).toBe(persian);

    // The whole form sent back is not a rename.
    const saved = await call("PATCH", `${BASE}/${id}`, "fa", { name: persian, isDefault: true });
    expect(saved.name).toBe(persian);
    expect(await stored()).toBe("In-app inbox");

    await call("PATCH", `${BASE}/${id}`, "fa", { name: "Bell" });
    expect(await stored()).toBe("Bell");
    expect((await call("GET", `${BASE}/${id}`, "fa")).name).toBe("Bell");
  });
});
