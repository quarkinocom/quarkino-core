import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");

// T16.4 — secure preview / draft-mode: mint + consume, no-store, no leak, RBAC.

describe("content preview (T16.4)", () => {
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
  const configurePreview = () =>
    prisma.setting.create({
      data: {
        key: "content_preview_secret",
        group: "frontend",
        label: "preview secret",
        type: "TEXT",
        value: encryptSecret("test-preview-secret"),
      },
    });
  const makeType = (key: string) =>
    post("/admin/content-types", { key, name: key, kind: "COLLECTION", isRoutable: true }).then(
      (r) => r.json().contentType,
    );
  const createEntry = (contentTypeId: string, slug: string) =>
    post("/admin/entries", { contentTypeId, title: slug, slug, data: {} }).then(
      (r) => r.json().entry,
    );

  it("mints a token and previews a DRAFT entry without leaking it publicly", async () => {
    await configurePreview();
    const type = await makeType("page");
    const draft = await createEntry(type.id, "secret-draft"); // stays DRAFT

    const minted = await post(`/admin/entries/${draft.id}/preview-token`, {});
    expect(minted.statusCode).toBe(201);
    const token = minted.json().token as string;
    expect(token).toBeTruthy();

    // the public page 404s (still a draft) …
    expect(
      (await app.inject({ method: "GET", url: "/content/page/secret-draft/page" })).statusCode,
    ).toBe(404);
    // … but preview with the token returns the composed draft page, uncached
    const preview = await app.inject({
      method: "GET",
      url: `/content/page/secret-draft/preview?token=${encodeURIComponent(token)}`,
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.headers["cache-control"]).toContain("no-store");
    expect(preview.json().entry).toMatchObject({ slug: "secret-draft" });
  });

  it("401s a missing, wrong, or mismatched token", async () => {
    await configurePreview();
    const type = await makeType("page");
    const a = await createEntry(type.id, "a");
    await createEntry(type.id, "b");
    const token = (await post(`/admin/entries/${a.id}/preview-token`, {})).json().token as string;

    // no token → 401
    expect((await app.inject({ method: "GET", url: "/content/page/a/preview" })).statusCode).toBe(
      401,
    );
    // garbage token → 401
    expect(
      (await app.inject({ method: "GET", url: "/content/page/a/preview?token=nope" })).statusCode,
    ).toBe(401);
    // a's token used on b's slug → 401 (bound to entry+slug)
    expect(
      (await app.inject({ method: "GET", url: `/content/page/b/preview?token=${token}` }))
        .statusCode,
    ).toBe(401);
  });

  it("404s a soft-deleted entry even with a valid token", async () => {
    await configurePreview();
    const type = await makeType("page");
    const e = await createEntry(type.id, "gone");
    const token = (await post(`/admin/entries/${e.id}/preview-token`, {})).json().token as string;
    await app.inject({ method: "DELETE", url: `/admin/entries/${e.id}`, headers: H() });
    expect(
      (await app.inject({ method: "GET", url: `/content/page/gone/preview?token=${token}` }))
        .statusCode,
    ).toBe(404);
  });

  it("disables preview when no secret is configured", async () => {
    const type = await makeType("page");
    const e = await createEntry(type.id, "p");
    expect((await post(`/admin/entries/${e.id}/preview-token`, {})).statusCode).toBe(400); // mint off
    expect(
      (await app.inject({ method: "GET", url: "/content/page/p/preview?token=x" })).statusCode,
    ).toBe(401); // consume off
  });

  it("guards the mint endpoint (401 tokenless, 403 non-content admin)", async () => {
    await configurePreview();
    const type = await makeType("page");
    const e = await createEntry(type.id, "p");
    expect(
      (await app.inject({ method: "POST", url: `/admin/entries/${e.id}/preview-token` }))
        .statusCode,
    ).toBe(401);
    const support = await prisma.user.create({
      data: { email: "s@x.com", role: "ADMIN" },
    });
    await giveSystemRole(support.id, "support");
    const res = await app.inject({
      method: "POST",
      url: `/admin/entries/${e.id}/preview-token`,
      headers: { cookie: `access_token=${app.jwt.sign({ userId: support.id })}` },
    });
    expect(res.statusCode).toBe(403);
  });
});
