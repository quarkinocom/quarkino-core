import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");

/**
 * `/admin/documents` — the documents people accept, and their versions
 * (M80 T80.15).
 *
 * The rule every scenario here leans on: a version is a draft until it is
 * published, and from then its text is what somebody accepted. So the tests
 * that matter are the refusals: a published version edited, a second publish,
 * a draft shown as current.
 */

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof asAdmin>>;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  admin = await asAdmin(app);
});

const call = (
  method: "GET" | "POST" | "PATCH",
  url: string,
  payload?: Record<string, unknown>,
  cookie: string | undefined = admin.cookie,
) =>
  app.inject({
    method,
    url: `/admin/documents${url}`,
    headers: cookie ? { cookie } : {},
    ...(payload ? { payload } : {}),
  });

const create = (key = "terms", extra: Record<string, unknown> = {}) =>
  call("POST", "/", { key, title: "Terms of service", ...extra });

const draft = (
  key: string,
  bodies: Record<string, string> = { en: "The terms." },
  effectiveAt?: string,
) => call("POST", `/${key}/versions`, { bodies, ...(effectiveAt ? { effectiveAt } : {}) });

const future = () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1_000).toISOString();

describe("POST /admin/documents — create a document", () => {
  it("S1 201 round-trip — the document exists, required by default, with no version and nothing current", async () => {
    const res = await create();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    expect(res.json()).toMatchObject({
      key: "terms",
      title: "Terms of service",
      isRequired: true,
      currentVersion: null,
      versions: [],
    });
    expect(await prisma.termsDocument.count({ where: { key: "terms" } })).toBe(1);
    const audit = await prisma.auditLog.findFirst({ where: { action: "terms_document.create" } });
    expect(audit?.targetId).toBe("terms");
  });

  it("S2 201 — a second, different input: an optional document", async () => {
    const res = await create("newsletter-terms", { isRequired: false });
    expect(res.statusCode).toBe(201);
    expect(res.json().isRequired).toBe(false);
  });

  it("S3 409 — a key that exists is refused, and the first document is untouched", async () => {
    await create("terms");
    const res = await call("POST", "/", { key: "terms", title: "Another" });
    expectError(res, 409, "CONFLICT");
    expect(res.json().error.key).toBe("documents.key_taken");
    expect((await prisma.termsDocument.findUniqueOrThrow({ where: { key: "terms" } })).title).toBe(
      "Terms of service",
    );
  });

  it("S4 400 — no title, a key that is not one, and a stray property are refused", async () => {
    expectError(await call("POST", "/", { key: "terms" }), 400);
    expectError(await call("POST", "/", { key: "Terms Of Service", title: "x" }), 400);
    expectError(await call("POST", "/", { key: "terms", title: "x", version: 3 }), 400);
    expect(await prisma.termsDocument.count()).toBe(0);
  });

  it("S5 401/403 — no session, a customer, and an operator without the settings grant", async () => {
    const body = { key: "terms", title: "x" };
    expectError(await call("POST", "/", body, ""), 401);
    expectError(await call("POST", "/", body, (await asUser(app)).cookie), 403);
    expectError(
      await call("POST", "/", body, (await asAdminWithout(app, "settings:manage")).cookie),
      403,
    );
    expect(await prisma.termsDocument.count()).toBe(0);
  });
});

describe("GET /admin/documents — list", () => {
  it("S1 200 — lists by key, with each document's current version and how many it has", async () => {
    await create("terms");
    await create("privacy");
    await draft("terms");
    await call("POST", "/terms/versions/1/publish");
    await draft("terms", { en: "A draft." });

    const res = await call("GET", "/");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ total: 2, page: 1 });
    expect(
      res
        .json()
        .documents.map((d: Record<string, unknown>) => [d.key, d.currentVersion, d.versionCount]),
    ).toEqual([
      ["privacy", null, 0],
      ["terms", 1, 2],
    ]);
    // The list is the index: no text travels in it.
    expect(JSON.stringify(res.json())).not.toContain("The terms.");
  });

  it("S2 200 — a second page, and a page size, are honoured", async () => {
    for (const key of ["aa", "bb", "cc"]) await create(key);
    const res = await call("GET", "/?page=2&pageSize=2");
    expect(res.json().documents.map((d: { key: string }) => d.key)).toEqual(["cc"]);
    expect(res.json().total).toBe(3);
  });

  it("S3 400 — an unknown query parameter is refused", async () => {
    expectError(await call("GET", "/?status=draft"), 400);
  });

  it("S4 401/403 — no session, and an operator without the grant", async () => {
    expectError(await call("GET", "/", undefined, ""), 401);
    expectError(
      await call("GET", "/", undefined, (await asAdminWithout(app, "settings:manage")).cookie),
      403,
    );
  });
});

describe("GET /admin/documents/{key} — one document with its versions", () => {
  it("S1 200 — every version newest first, each with its state, and which one is current", async () => {
    await create();
    await draft("terms", { en: "One.", fa: "یک." });
    await call("POST", "/terms/versions/1/publish");
    await draft("terms", { en: "Two." }, future());
    await call("POST", "/terms/versions/2/publish");
    await draft("terms", { en: "Three." });

    const res = await call("GET", "/terms");
    expect(res.statusCode).toBe(200);
    expect(res.json().currentVersion).toBe(1);
    expect(
      res.json().versions.map((v: Record<string, unknown>) => [v.version, v.state, v.isCurrent]),
    ).toEqual([
      [3, "draft", false],
      [2, "scheduled", false],
      [1, "effective", true],
    ]);
    expect(res.json().versions[2].bodies).toEqual({ en: "One.", fa: "یک." });
  });

  it("S2 404 — an unknown key", async () => {
    const res = await call("GET", "/nothing");
    expectError(res, 404, "NOT_FOUND");
    expect(res.json().error.key).toBe("documents.not_found");
  });

  it("S3 401/403 — no session, and an operator without the grant", async () => {
    await create();
    expectError(await call("GET", "/terms", undefined, ""), 401);
    expectError(
      await call("GET", "/terms", undefined, (await asAdminWithout(app, "settings:manage")).cookie),
      403,
    );
  });
});

describe("PATCH /admin/documents/{key} — rename, or change whether it is required", () => {
  it("S1 200 round-trip — the title changes, the key does not, and the change is audited", async () => {
    await create();
    const res = await call("PATCH", "/terms", { title: "Terms and conditions" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      key: "terms",
      title: "Terms and conditions",
      isRequired: true,
    });
    const row = await prisma.termsDocument.findUniqueOrThrow({ where: { key: "terms" } });
    expect(row.title).toBe("Terms and conditions");
    expect(await prisma.auditLog.count({ where: { action: "terms_document.update" } })).toBe(1);
  });

  it("S2 200 — a second, different input: required is switched off, and the title is left alone", async () => {
    await create();
    const res = await call("PATCH", "/terms", { isRequired: false });
    expect(res.json()).toMatchObject({ title: "Terms of service", isRequired: false });
  });

  it("S2b 200 round-trip — required at registration is switched on, kept, and audited with its value (#1377)", async () => {
    await create();
    expect((await call("GET", "/terms")).json().requiredAtRegistration).toBe(false);
    const res = await call("PATCH", "/terms", { requiredAtRegistration: true });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json()).toMatchObject({ requiredAtRegistration: true, isRequired: true });
    const row = await prisma.termsDocument.findUniqueOrThrow({ where: { key: "terms" } });
    expect(row.requiredAtRegistration).toBe(true);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "terms_document.update" },
    });
    expect(audit.metadata).toMatchObject({
      changed: ["requiredAtRegistration"],
      requiredAtRegistration: true,
    });
    // And created so from the start.
    const created = await create("privacy", { requiredAtRegistration: true });
    expect(created.json().requiredAtRegistration).toBe(true);
  });

  it("S3 400 — an empty body, a key in the body, and a null title are refused", async () => {
    await create();
    expectError(await call("PATCH", "/terms", {}), 400);
    expectError(await call("PATCH", "/terms", { key: "other" }), 400);
    expectError(await call("PATCH", "/terms", { title: null }), 400);
  });

  it("S4 404 — an unknown key", async () => {
    expectError(await call("PATCH", "/nothing", { title: "x" }), 404, "NOT_FOUND");
  });

  it("S5 401/403 — no session, and an operator without the grant", async () => {
    await create();
    expectError(await call("PATCH", "/terms", { title: "x" }, ""), 401);
    expectError(
      await call(
        "PATCH",
        "/terms",
        { title: "x" },
        (await asAdminWithout(app, "settings:manage")).cookie,
      ),
      403,
    );
  });
});

describe("POST /admin/documents/{key}/versions — add a draft", () => {
  it("S1 201 round-trip — the first draft is version 1, and nothing is current because of it", async () => {
    await create();
    const res = await draft("terms", { en: "The terms.", fa: "شرایط." });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    expect(res.json()).toMatchObject({
      version: 1,
      state: "draft",
      isCurrent: false,
      bodies: { en: "The terms.", fa: "شرایط." },
      publishedAt: null,
      effectiveAt: null,
    });
    expect((await call("GET", "/terms")).json().currentVersion).toBeNull();
  });

  it("S2 201 — a second draft is version 2, with the date it was given", async () => {
    await create();
    await draft("terms");
    const when = future();
    const res = await draft("terms", { en: "Later." }, when);
    expect(res.json()).toMatchObject({ version: 2, effectiveAt: when });
  });

  it("S3 400/422 — no text, an empty text, a locale that is not one", async () => {
    await create();
    expectError(await call("POST", "/terms/versions", {}), 400);
    expectError(await call("POST", "/terms/versions", { bodies: {} }), 400);
    expectError(await call("POST", "/terms/versions", { bodies: { en: "" } }), 400);
    const badLocale = await call("POST", "/terms/versions", {
      bodies: { "not a locale": "Text." },
    });
    expectError(badLocale, 422, "VALIDATION_FAILED");
    expect(badLocale.json().error.key).toBe("documents.invalid_version");
    const blank = await call("POST", "/terms/versions", { bodies: { en: "   " } });
    expectError(blank, 422, "VALIDATION_FAILED");
    expect(await prisma.termsDocumentVersion.count()).toBe(0);
  });

  it("S4 404 — an unknown document", async () => {
    expectError(await draft("nothing"), 404, "NOT_FOUND");
  });

  it("S5 401/403 — no session, and an operator without the grant", async () => {
    await create();
    const body = { bodies: { en: "x" } };
    expectError(await call("POST", "/terms/versions", body, ""), 401);
    expectError(
      await call(
        "POST",
        "/terms/versions",
        body,
        (await asAdminWithout(app, "settings:manage")).cookie,
      ),
      403,
    );
  });
});

describe("PATCH /admin/documents/{key}/versions/{version} — edit a draft", () => {
  it("S1 200 round-trip — a draft's text and date change", async () => {
    await create();
    await draft("terms");
    const when = future();
    const res = await call("PATCH", "/terms/versions/1", {
      bodies: { en: "Reworded." },
      effectiveAt: when,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      bodies: { en: "Reworded." },
      effectiveAt: when,
      state: "draft",
    });
  });

  it("S2 200 — a second, different input: the date alone is cleared with null, and the text is left alone", async () => {
    await create();
    await draft("terms", { en: "Kept." }, future());
    const res = await call("PATCH", "/terms/versions/1", { effectiveAt: null });
    expect(res.json()).toMatchObject({ bodies: { en: "Kept." }, effectiveAt: null });
  });

  it("🔴 S3 409 — AC5: a published version cannot be edited, in its text or its date, and is unchanged", async () => {
    await create();
    await draft("terms", { en: "What people accepted." });
    await call("POST", "/terms/versions/1/publish");
    const before = await prisma.termsDocumentVersion.findFirstOrThrow();

    for (const patch of [{ bodies: { en: "Something else." } }, { effectiveAt: future() }]) {
      const res = await call("PATCH", "/terms/versions/1", patch);
      expectError(res, 409, "CONFLICT");
      expect(res.json().error.key).toBe("documents.version_published");
    }
    const after = await prisma.termsDocumentVersion.findFirstOrThrow();
    expect(after.bodies).toEqual({ en: "What people accepted." });
    expect(after.effectiveAt).toEqual(before.effectiveAt);
  });

  it("S4 400/404 — an empty body; an unknown version; an unknown document", async () => {
    await create();
    await draft("terms");
    expectError(await call("PATCH", "/terms/versions/1", {}), 400);
    const missing = await call("PATCH", "/terms/versions/9", { bodies: { en: "x" } });
    expectError(missing, 404, "NOT_FOUND");
    expect(missing.json().error.key).toBe("documents.version_not_found");
    expectError(await call("PATCH", "/nothing/versions/1", { bodies: { en: "x" } }), 404);
  });

  it("S5 401/403 — no session, and an operator without the grant", async () => {
    await create();
    await draft("terms");
    const body = { bodies: { en: "x" } };
    expectError(await call("PATCH", "/terms/versions/1", body, ""), 401);
    expectError(
      await call(
        "PATCH",
        "/terms/versions/1",
        body,
        (await asAdminWithout(app, "settings:manage")).cookie,
      ),
      403,
    );
  });
});

describe("POST /admin/documents/{key}/versions/{version}/publish", () => {
  it("S1 200 round-trip — a draft with no date takes effect now and is the current version", async () => {
    await create();
    await draft("terms");
    const res = await call("POST", "/terms/versions/1/publish");
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json()).toMatchObject({ version: 1, state: "effective", isCurrent: true });
    expect(res.json().publishedAt).not.toBeNull();
    expect(res.json().effectiveAt).toBe(res.json().publishedAt);
    expect(await prisma.auditLog.count({ where: { action: "terms_version.publish" } })).toBe(1);
  });

  it("S2 200 — a draft dated in the future is scheduled: published, and not yet current", async () => {
    await create();
    await draft("terms");
    await call("POST", "/terms/versions/1/publish");
    await draft("terms", { en: "Next month's." }, future());

    const res = await call("POST", "/terms/versions/2/publish");
    expect(res.json()).toMatchObject({ version: 2, state: "scheduled", isCurrent: false });
    expect((await call("GET", "/terms")).json().currentVersion).toBe(1);
  });

  it("🔴 #349 409 — a date past which another version took effect: it would never be in force", async () => {
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    await create();
    // The first text, agreed on paper long ago: its past date is taken.
    await draft("terms", { en: "The first." }, daysAgo(30));
    const first = await call("POST", "/terms/versions/1/publish");
    expect(first.json()).toMatchObject({ version: 1, isCurrent: true });

    await draft("terms", { en: "The late one." }, daysAgo(40));
    const res = await call("POST", "/terms/versions/2/publish");
    expect(expectError(res, 409).key).toBe("documents.version_never_in_force");
    const row = await prisma.termsDocumentVersion.findFirstOrThrow({ where: { version: 2 } });
    expect(row.publishedAt).toBeNull();

    // The draft is still one: another date, still past but after the first's, and it is in force.
    await call("PATCH", "/terms/versions/2", { effectiveAt: daysAgo(1) });
    expect((await call("POST", "/terms/versions/2/publish")).json()).toMatchObject({
      state: "effective",
      isCurrent: true,
    });
  });

  it("S3 409 — a version already published is not published again, and its dates stand", async () => {
    await create();
    await draft("terms");
    const first = (await call("POST", "/terms/versions/1/publish")).json();
    const again = await call("POST", "/terms/versions/1/publish");
    expectError(again, 409, "CONFLICT");
    expect(again.json().error.key).toBe("documents.version_published");
    const row = await prisma.termsDocumentVersion.findFirstOrThrow();
    expect(row.publishedAt?.toISOString()).toBe(first.publishedAt);
  });

  it("🔴 S6 409 — a draft edited while it is published says so, and stays a draft (#358)", async () => {
    await create();
    await draft("terms");
    // An edit that has written its row and not committed: the publish has read the
    // draft as it was, and waits for the row.
    let publishing!: Promise<Awaited<ReturnType<typeof call>>>;
    await prisma.$transaction(
      async (tx) => {
        await tx.termsDocumentVersion.updateMany({
          where: { version: 1 },
          data: { effectiveAt: new Date(future()) },
        });
        publishing = Promise.resolve(call("POST", "/terms/versions/1/publish"));
        await vi.waitFor(async () => {
          const [row] = await prisma.$queryRaw<{ waiting: bigint }[]>`
          SELECT count(*) AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query ILIKE '%terms_document_versions%'`;
          expect(Number(row!.waiting)).toBeGreaterThan(0);
        }, 10_000);
      },
      { timeout: 15_000 },
    );
    const res = await publishing;
    expect(expectError(res, 409).key).toBe("documents.draft_changed");
    expect((await prisma.termsDocumentVersion.findFirstOrThrow()).publishedAt).toBeNull();
  });

  it("S4 404 — an unknown version, and an unknown document", async () => {
    await create();
    expectError(await call("POST", "/terms/versions/1/publish"), 404, "NOT_FOUND");
    expectError(await call("POST", "/nothing/versions/1/publish"), 404, "NOT_FOUND");
  });

  it("S5 401/403 — no session, and an operator without the grant", async () => {
    await create();
    await draft("terms");
    expectError(await call("POST", "/terms/versions/1/publish", undefined, ""), 401);
    expectError(
      await call(
        "POST",
        "/terms/versions/1/publish",
        undefined,
        (await asAdminWithout(app, "settings:manage")).cookie,
      ),
      403,
    );
    expect((await prisma.termsDocumentVersion.findFirstOrThrow()).publishedAt).toBeNull();
  });
});
