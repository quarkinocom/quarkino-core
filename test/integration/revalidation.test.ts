import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");

// T16.5 — publishing enqueues a revalidation webhook (fan-out paths); no-op unset.

describe("revalidation enqueue (T16.5)", () => {
  let app: FastifyInstance;
  let cookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const admin = await prisma.user.create({
      data: { email: "admin@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie });
  const post = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url, headers: H(), payload });
  const configure = () =>
    prisma.setting.createMany({
      data: [
        {
          key: "revalidate_webhook_url",
          group: "frontend",
          label: "url",
          type: "TEXT",
          value: "https://fe/api/revalidate",
        },
        {
          key: "revalidate_webhook_secret",
          group: "frontend",
          label: "secret",
          type: "TEXT",
          value: encryptSecret("webhook-secret"),
        },
      ],
    });
  const makeType = (key: string) =>
    post("/admin/content-types", { key, name: key, kind: "COLLECTION", isRoutable: true }).then(
      (r) => r.json().contentType,
    );
  const createEntry = (contentTypeId: string, slug: string) =>
    post("/admin/entries", { contentTypeId, title: slug, slug, data: {} }).then(
      (r) => r.json().entry,
    );

  it("enqueues a revalidation job with the entry's path on publish (when configured)", async () => {
    await configure();
    const type = await makeType("page");
    const entry = await createEntry(type.id, "hello");
    mockQueues.revalidationQueue.add.mockClear();

    await post(`/admin/entries/${entry.id}/publish`, {});

    expect(mockQueues.revalidationQueue.add).toHaveBeenCalled();
    const payload = mockQueues.revalidationQueue.add.mock.calls.at(-1)![1];
    expect(payload.paths).toContain("/page/hello");
    expect(payload.tags).toContain("type:page");
  });

  it("does not enqueue when revalidation is unconfigured", async () => {
    const type = await makeType("page");
    const entry = await createEntry(type.id, "hello");
    mockQueues.revalidationQueue.add.mockClear();

    await post(`/admin/entries/${entry.id}/publish`, {});

    expect(mockQueues.revalidationQueue.add).not.toHaveBeenCalled();
  });
});
