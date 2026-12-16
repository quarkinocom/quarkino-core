import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");
const { bearer } = await import("../../helpers/token-transport.js");
const { requiresAcceptance, declareDocument } =
  await import("../../../src/modules/kernel/public/documents.js");

/**
 * Documents a person accepts (M80 T80.15): the public text, a person's own
 * standing, their acceptance, and the guard a route opts into.
 *
 * Time is the subject of half of these, and the routes read the real clock. So
 * a version "becomes effective" here the way it does in production, by its
 * date passing: the test writes a date into the past or the future, and never
 * mocks the clock the code reads.
 */

let app: FastifyInstance;

const DAY = 24 * 60 * 60 * 1_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const ahead = (days: number) => new Date(Date.now() + days * DAY);

/** A document with published versions, each effective at the date given. */
async function seed(
  key: string,
  versions: { bodies?: Record<string, string>; effectiveAt: Date | null; published?: boolean }[],
  isRequired = true,
) {
  const document = await prisma.termsDocument.create({
    data: { key, title: `The ${key}`, isRequired },
  });
  let number = 0;
  for (const version of versions) {
    number += 1;
    await prisma.termsDocumentVersion.create({
      data: {
        documentId: document.id,
        version: number,
        bodies: version.bodies ?? { en: `${key} v${number}` },
        effectiveAt: version.effectiveAt,
        publishedAt: version.published === false ? null : ago(30),
      },
    });
  }
  return document;
}

beforeAll(async () => {
  app = await buildApp();
  // A route of the test's own behind the guard, as a module would declare one.
  app.get(
    "/_guarded/terms",
    { onRequest: app.authenticate, preHandler: requiresAcceptance("terms") },
    async () => ({ served: true }),
  );
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

const read = (key: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url: `/documents/${key}`, headers });
const mine = (cookie?: string) =>
  app.inject({ method: "GET", url: "/me/documents", headers: cookie ? { cookie } : {} });
const accept = (cookie: string | undefined, key: string, payload: unknown, headers = {}) =>
  app.inject({
    method: "POST",
    url: `/me/documents/${key}/accept`,
    headers: { ...(cookie ? { cookie } : {}), ...headers },
    payload: payload as Record<string, unknown>,
  });
const guarded = (cookie: string) =>
  app.inject({ method: "GET", url: "/_guarded/terms", headers: { cookie } });

describe("GET /documents/{key} — the current text, for anybody", () => {
  it("S1 200 — with no session: the version in force, its number and its date", async () => {
    await seed("terms", [{ effectiveAt: ago(10) }]);
    const res = await read("terms");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      key: "terms",
      title: "The terms",
      isRequired: true,
      version: 1,
      locale: "en",
      availableLocales: ["en"],
      body: "terms v1",
    });
  });

  it("🔴 S2 200 — of three versions, the one whose date passed LAST is served: not the newest, not a draft", async () => {
    await seed("terms", [
      { effectiveAt: ago(20) },
      { effectiveAt: ago(5) },
      { effectiveAt: ahead(5) },
      { effectiveAt: ago(1), published: false },
    ]);
    const res = await read("terms");
    expect(res.json()).toMatchObject({ version: 2, body: "terms v2" });
  });

  it("S3 200 locale — the reader's language where the version has it, the fallback where it does not", async () => {
    await seed("terms", [{ effectiveAt: ago(1), bodies: { en: "English.", fa: "فارسی." } }]);
    expect((await read("terms", { "accept-language": "fa" })).json()).toMatchObject({
      locale: "fa",
      body: "فارسی.",
      availableLocales: ["en", "fa"],
    });
    expect((await read("terms", { "accept-language": "de" })).json()).toMatchObject({
      locale: "en",
      body: "English.",
    });
  });

  it("S4 200 — a version with neither the reader's language nor the fallback serves what it has", async () => {
    await seed("terms", [{ effectiveAt: ago(1), bodies: { fa: "فقط فارسی." } }]);
    expect((await read("terms", { "accept-language": "de" })).json()).toMatchObject({
      locale: "fa",
      body: "فقط فارسی.",
    });
  });

  it("🔒 S5 404 — unknown, only a draft, and only a future version are ONE answer: a draft is not public", async () => {
    await seed("drafted", [{ effectiveAt: ago(1), published: false }]);
    await seed("scheduled", [{ effectiveAt: ahead(3) }]);
    const answers = [];
    for (const key of ["nothing", "drafted", "scheduled"]) {
      const res = await read(key);
      expectError(res, 404, "NOT_FOUND");
      answers.push(res.json().error);
    }
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
  });

  it("S6 400 — a key that is not one", async () => {
    expectError(await read("Not%20A%20Key"), 400);
  });
});

describe("GET /me/documents — where I stand on each document", () => {
  it("S1 200 — a required document I have not accepted is owed; one with nothing in force is not listed", async () => {
    await seed("terms", [{ effectiveAt: ago(1) }]);
    await seed("drafted", [{ effectiveAt: null, published: false }]);
    const user = await asUser(app);

    const res = await mine(user.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(res.json().documents).toEqual([
      expect.objectContaining({
        key: "terms",
        currentVersion: 1,
        acceptedVersion: null,
        acceptedAt: null,
        accepted: false,
        acceptanceRequired: true,
      }),
    ]);
    expectNoPii(res.json());
  });

  it("S2 200 — after accepting: accepted, nothing owed; an optional document is never owed", async () => {
    await seed("terms", [{ effectiveAt: ago(1) }]);
    await seed("newsletter", [{ effectiveAt: ago(1) }], false);
    const user = await asUser(app);
    await accept(user.cookie, "terms", { version: 1 });

    const byKey = Object.fromEntries(
      (await mine(user.cookie)).json().documents.map((d: { key: string }) => [d.key, d]),
    );
    expect(byKey.terms).toMatchObject({
      acceptedVersion: 1,
      accepted: true,
      acceptanceRequired: false,
    });
    expect(byKey.newsletter).toMatchObject({ accepted: false, acceptanceRequired: false });
  });

  it("🔴 S3 200 — AC3: a newer version in force shows the OLD acceptance and owes the new one", async () => {
    const document = await seed("terms", [{ effectiveAt: ago(10) }]);
    const user = await asUser(app);
    await accept(user.cookie, "terms", { version: 1 });
    await prisma.termsDocumentVersion.create({
      data: {
        documentId: document.id,
        version: 2,
        bodies: { en: "v2" },
        effectiveAt: ago(1),
        publishedAt: ago(2),
      },
    });

    expect((await mine(user.cookie)).json().documents[0]).toMatchObject({
      currentVersion: 2,
      acceptedVersion: 1,
      accepted: false,
      acceptanceRequired: true,
    });
  });

  it("🔒 S4 200 — AC7: another person's acceptance is not mine", async () => {
    await seed("terms", [{ effectiveAt: ago(1) }]);
    const one = await asUser(app);
    const two = await asUser(app);
    await accept(one.cookie, "terms", { version: 1 });

    expect((await mine(two.cookie)).json().documents[0]).toMatchObject({
      acceptedVersion: null,
      accepted: false,
    });
  });

  it("S5 401 — no session, and a garbage token", async () => {
    expectError(await mine(), 401);
    expectError(await mine("access_token=rubbish"), 401);
  });
});

describe("POST /me/documents/{key}/accept", () => {
  it("S1 200 round-trip — records who, which version, when, and the address and device", async () => {
    await seed("terms", [{ effectiveAt: ago(1) }]);
    const user = await asUser(app);

    const res = await accept(
      user.cookie,
      "terms",
      { version: 1 },
      { "x-device-id": "phone-0000-0001" },
    );
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json()).toMatchObject({ key: "terms", version: 1 });

    const row = await prisma.termsAcceptance.findFirstOrThrow({ include: { version: true } });
    expect(row.userId).toBe(user.id);
    expect(row.version.version).toBe(1);
    expect(row.deviceId).toBe("phone-0000-0001");
    expect(row.ipAddress).toBeTruthy();
    expect(res.json().acceptedAt).toBe(row.acceptedAt.toISOString());
  });

  it("S2 200 — accepting twice is accepting once: one row, and the first moment stands", async () => {
    await seed("terms", [{ effectiveAt: ago(1) }]);
    const user = await asUser(app);
    const first = await accept(user.cookie, "terms", { version: 1 });
    const again = await accept(user.cookie, "terms", { version: 1 });
    expect(again.statusCode).toBe(200);
    expect(again.json().acceptedAt).toBe(first.json().acceptedAt);
    expect(await prisma.termsAcceptance.count()).toBe(1);
  });

  it("🔴 S3 409 — AC4: a version that is not the current one, older or not yet in force, is refused", async () => {
    await seed("terms", [
      { effectiveAt: ago(10) },
      { effectiveAt: ago(1) },
      { effectiveAt: ahead(5) },
    ]);
    const user = await asUser(app);

    for (const version of [1, 3, 9]) {
      const res = await accept(user.cookie, "terms", { version });
      expectError(res, 409, "CONFLICT");
      expect(res.json().error.key).toBe("documents.version_not_current");
      expect(res.json().error.message).toContain("2");
    }
    expect(await prisma.termsAcceptance.count()).toBe(0);
  });

  it("S4 404 — an unknown document, and one with nothing in force", async () => {
    await seed("drafted", [{ effectiveAt: null, published: false }]);
    const user = await asUser(app);
    expectError(await accept(user.cookie, "nothing", { version: 1 }), 404, "NOT_FOUND");
    expectError(await accept(user.cookie, "drafted", { version: 1 }), 404, "NOT_FOUND");
  });

  it("S5 400 — no version, a version that is not a number, and a stray property", async () => {
    await seed("terms", [{ effectiveAt: ago(1) }]);
    const user = await asUser(app);
    expectError(await accept(user.cookie, "terms", {}), 400);
    expectError(await accept(user.cookie, "terms", { version: "latest" }), 400);
    // 🔒 The stray one is the security case: a body that could name the person.
    expectError(await accept(user.cookie, "terms", { version: 1, userId: "someone-else" }), 400);
    expect(await prisma.termsAcceptance.count()).toBe(0);
  });

  it("S6 401 — no session", async () => {
    await seed("terms", [{ effectiveAt: ago(1) }]);
    expectError(await accept(undefined, "terms", { version: 1 }), 401);
  });

  it("🔒 S7 403 — a support session acting as the person cannot accept for them", async () => {
    await seed("terms", [{ effectiveAt: ago(1) }]);
    const user = await asUser(app);
    const operator = await asUser(app);
    // An impersonation access token: the customer's id, and who is really acting.
    const token = app.jwt.sign({ userId: user.id, impersonatorId: operator.id });
    const res = await app.inject({
      method: "POST",
      url: "/me/documents/terms/accept",
      headers: bearer(token),
      payload: { version: 1 },
    });
    // Whatever refuses it, it is refused and nothing is written. Where the
    // visit itself is still live, the refusal is this route's own.
    expect([401, 403]).toContain(res.statusCode);
    expect(await prisma.termsAcceptance.count()).toBe(0);
  });

  it("S8 200 — a bearer session accepts as itself", async () => {
    await seed("terms", [{ effectiveAt: ago(1) }]);
    const user = await asUser(app);
    const res = await app.inject({
      method: "POST",
      url: "/me/documents/terms/accept",
      headers: bearer(user.cookie.replace(/^access_token=/, "")),
      payload: { version: 1 },
    });
    expect(res.statusCode).toBe(200);
    expect((await prisma.termsAcceptance.findFirstOrThrow()).userId).toBe(user.id);
  });
});

describe("requiresAcceptance(key) — the guard a route opts into", () => {
  it("🔴 AC1: without an acceptance the route answers 403 with the key and the current version", async () => {
    await seed("terms", [{ effectiveAt: ago(10) }, { effectiveAt: ago(1) }]);
    const user = await asUser(app);

    const res = await guarded(user.cookie);
    expectError(res, 403, "FORBIDDEN");
    expect(res.json().error.key).toBe("documents.acceptance_required");
    expect(res.json().error.details).toEqual({ key: "terms", version: 2 });
  });

  it("AC2: after accepting the current version the route is served", async () => {
    await seed("terms", [{ effectiveAt: ago(1) }]);
    const user = await asUser(app);
    await accept(user.cookie, "terms", { version: 1 });
    const res = await guarded(user.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ served: true });
  });

  it("🔴 AC3: a new version becoming effective closes the route again, until it is accepted", async () => {
    const document = await seed("terms", [{ effectiveAt: ago(10) }]);
    const user = await asUser(app);
    await accept(user.cookie, "terms", { version: 1 });
    expect((await guarded(user.cookie)).statusCode).toBe(200);

    // Published for next week: nothing changes yet.
    const next = await prisma.termsDocumentVersion.create({
      data: {
        documentId: document.id,
        version: 2,
        bodies: { en: "v2" },
        effectiveAt: ahead(7),
        publishedAt: new Date(),
      },
    });
    expect((await guarded(user.cookie)).statusCode).toBe(200);

    // Next week arrives.
    await prisma.termsDocumentVersion.update({
      where: { id: next.id },
      data: { effectiveAt: ago(0.01) },
    });
    const closed = await guarded(user.cookie);
    expect(closed.statusCode).toBe(403);
    expect(closed.json().error.details).toEqual({ key: "terms", version: 2 });

    await accept(user.cookie, "terms", { version: 2 });
    expect((await guarded(user.cookie)).statusCode).toBe(200);
  });

  it("🔒 one person's acceptance opens the route for nobody else", async () => {
    await seed("terms", [{ effectiveAt: ago(1) }]);
    const one = await asUser(app);
    const two = await asUser(app);
    await accept(one.cookie, "terms", { version: 1 });
    expect((await guarded(two.cookie)).statusCode).toBe(403);
  });

  it("a document that does not exist, has nothing in force, or is not required, lets people through", async () => {
    const user = await asUser(app);
    expect((await guarded(user.cookie)).statusCode, "no such document").toBe(200);

    const document = await seed("terms", [{ effectiveAt: ahead(3) }]);
    expect((await guarded(user.cookie)).statusCode, "nothing in force yet").toBe(200);

    await prisma.termsDocumentVersion.updateMany({ data: { effectiveAt: ago(1) } });
    expect((await guarded(user.cookie)).statusCode, "in force and required").toBe(403);

    await prisma.termsDocument.update({ where: { id: document.id }, data: { isRequired: false } });
    expect((await guarded(user.cookie)).statusCode, "not required").toBe(200);
  });

  it("with no session the route is the auth guard's to refuse: 401, not 403", async () => {
    await seed("terms", [{ effectiveAt: ago(1) }]);
    const res = await app.inject({ method: "GET", url: "/_guarded/terms" });
    expect(res.statusCode).toBe(401);
  });
});

describe("a document a module declares (AC8)", () => {
  it("appears in the panel with no core edit, and declaring it again changes nothing an operator set", async () => {
    await declareDocument({ key: "lookup-terms", title: "Lookup terms" });
    const { asAdmin } = await import("../../helpers/actors.js");
    const admin = await asAdmin(app);
    const list = () =>
      app.inject({ method: "GET", url: "/admin/documents/", headers: { cookie: admin.cookie } });
    expect((await list()).json().documents.map((d: { key: string }) => d.key)).toEqual([
      "lookup-terms",
    ]);

    await prisma.termsDocument.update({
      where: { key: "lookup-terms" },
      data: { title: "The operator's title", isRequired: false },
    });
    await declareDocument({ key: "lookup-terms", title: "Lookup terms" });
    expect((await list()).json().documents[0]).toMatchObject({
      title: "The operator's title",
      isRequired: false,
    });
    expect(await prisma.termsDocument.count()).toBe(1);
  });
});

describe("the data export (AC6)", () => {
  it("lists every acceptance with its document, version and time", async () => {
    await seed("terms", [{ effectiveAt: ago(10) }, { effectiveAt: ago(1) }]);
    await seed("privacy", [{ effectiveAt: ago(1) }]);
    const user = await asUser(app);
    await accept(user.cookie, "terms", { version: 2 }, { "x-device-id": "phone-0000-0001" });
    await accept(user.cookie, "privacy", { version: 1 });

    const { buildExportBundle } = await import("../../../src/services/privacy/export-bundle.js");
    const bundle = (await buildExportBundle(user.id)) as unknown as {
      sections: { documentAcceptances: Record<string, unknown>[] };
    };
    const rows = bundle.sections.documentAcceptances;
    expect(rows.map((row) => [row.document, row.version]).sort()).toEqual([
      ["privacy", 1],
      ["terms", 2],
    ]);
    const terms = rows.find((row) => row.document === "terms")!;
    expect(typeof terms.acceptedAt).toBe("string");
    expect(terms.deviceId).toBe("phone-0000-0001");
  });
});
