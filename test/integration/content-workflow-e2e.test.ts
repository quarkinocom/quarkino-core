import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
const { runDueContentSchedules } =
  await import("../../src/services/content/content-schedule.service.js");

// T16.6 — full M16 flow through HTTP: edit → versions → schedule → sweep →
// preview → rollback → revalidation. One reset so the request count stays low.

describe("content workflow e2e (T16.6)", () => {
  let app: FastifyInstance;
  let cookie: string;

  beforeAll(async () => {
    await resetDatabase();
    await prisma.setting.createMany({
      data: [
        {
          key: "revalidate_webhook_url",
          group: "frontend",
          label: "url",
          type: "TEXT",
          value: "https://fe/revalidate",
        },
        {
          key: "revalidate_webhook_secret",
          group: "frontend",
          label: "s",
          type: "TEXT",
          value: encryptSecret("wsec"),
        },
        {
          key: "content_preview_secret",
          group: "frontend",
          label: "p",
          type: "TEXT",
          value: encryptSecret("psec"),
        },
      ],
    });
    app = await buildApp();
    await app.ready();
    const admin = await prisma.user.create({
      data: { email: "admin@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });
  afterAll(async () => {
    await app.close();
  });

  const H = () => ({ cookie });
  const post = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url, headers: H(), payload });
  const patch = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url, headers: H(), payload });
  const get = (url: string) => app.inject({ method: "GET", url, headers: H() });

  it("runs edit → version → schedule → sweep → preview → rollback → revalidation", async () => {
    // build a type with a field, create + edit an entry → versions accrue
    const type = (
      await post("/admin/content-types", {
        key: "article",
        name: "Article",
        kind: "COLLECTION",
        isRoutable: true,
      })
    ).json().contentType;
    const body = (
      await post("/admin/content-fields", { key: "body", label: "Body", type: "TEXT" })
    ).json().field;
    await post(`/admin/content-types/${type.id}/fields`, { fieldId: body.id });

    const entry = (
      await post("/admin/entries", {
        contentTypeId: type.id,
        title: "v1",
        slug: "a",
        data: { body: "first" },
      })
    ).json().entry; // SAVE v1
    await patch(`/admin/entries/${entry.id}`, { data: { body: "second" } }); // SAVE v2
    expect((await get(`/admin/entries/${entry.id}/versions`)).json().total).toBe(2);

    // schedule a publish, force it due, sweep → published + SCHEDULED_PUBLISH version
    await patch(`/admin/entries/${entry.id}/schedule`, {
      publishAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    await prisma.entry.update({
      where: { id: entry.id },
      data: { scheduledPublishAt: new Date(Date.now() - 1000) },
    });
    mockQueues.revalidationQueue.add.mockClear();
    const swept = await runDueContentSchedules(new Date());
    expect(swept.published).toBe(1);
    expect((await get(`/admin/entries/${entry.id}`)).json().entry.status).toBe("PUBLISHED");
    expect(
      await prisma.entryVersion.count({ where: { entryId: entry.id, event: "SCHEDULED_PUBLISH" } }),
    ).toBe(1);
    // the sweep enqueued a revalidation for the entry's path
    expect(mockQueues.revalidationQueue.add).toHaveBeenCalled();
    expect(mockQueues.revalidationQueue.add.mock.calls.at(-1)![1].paths).toContain("/article/a");

    // preview a separate DRAFT via a minted token (uncached)
    const draft = (
      await post("/admin/entries", {
        contentTypeId: type.id,
        title: "d",
        slug: "d",
        data: { body: "wip" },
      })
    ).json().entry;
    const token = (await post(`/admin/entries/${draft.id}/preview-token`, {})).json()
      .token as string;
    const preview = await app.inject({
      method: "GET",
      url: `/content/article/d/preview?token=${encodeURIComponent(token)}`,
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.headers["cache-control"]).toContain("no-store");
    expect(preview.json().entry.fields.body).toBe("wip");

    // roll the first entry back to v1 → DRAFT + ROLLBACK version
    const v1 = (await get(`/admin/entries/${entry.id}/versions`))
      .json()
      .versions.find((v: { versionNumber: number }) => v.versionNumber === 1);
    const rolled = await post(`/admin/entries/${entry.id}/versions/${v1.id}/rollback`, {});
    expect(rolled.statusCode).toBe(200);
    expect(rolled.json().entry).toMatchObject({ status: "DRAFT", data: { body: "first" } });
    expect(
      await prisma.entryVersion.count({ where: { entryId: entry.id, event: "ROLLBACK" } }),
    ).toBe(1);
  });
});
