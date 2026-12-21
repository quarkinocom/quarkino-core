import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");
const { setFeature } = await import("../../../src/services/features/feature-flags.service.js");

/**
 * Endpoint QA for the public comment surface (M30 T30.25 / issue #595).
 *
 * The two routes are one configuration apart from being four different
 * endpoints, so almost every scenario here carries its OWN content type with
 * its own `config.ugc` — a shared fixture would make the configuration
 * invisible, which is the one thing these tests exist to pin.
 */

let app: FastifyInstance;

const unique = () => Math.random().toString(36).slice(2, 10);

/** A fresh source address per post: the per-route limiter is shared by the file. */
const randomIp = () =>
  `10.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`;

const AUTO_GUEST = {
  enabled: true,
  moderation: "auto",
  allowGuests: true,
  requireLogin: false,
  maxDepth: 3,
  allowUserReplies: true,
  fields: { name: "required", email: "required", text: "required" },
};

const MANUAL_MEMBER = {
  enabled: true,
  moderation: "manual",
  allowGuests: true,
  requireLogin: false,
  maxDepth: 2,
  allowUserReplies: true,
  fields: { name: "required", email: "required", text: "required", website: "optional" },
};

/** A UGC-enabled content type plus one published entry of it. */
async function ugcEntry(
  config: Prisma.InputJsonObject = AUTO_GUEST,
  entry: Prisma.InputJsonObject = {},
) {
  const type = await prisma.contentType.create({
    data: {
      key: `product-${unique()}`,
      name: "Product",
      kind: "COLLECTION",
      config: { ugc: config },
    },
  });
  const row = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "A bag",
      slug: `bag-${unique()}`,
      status: "PUBLISHED",
      locale: "en",
      data: {},
      ...entry,
    },
  });
  return { typeKey: type.key, typeId: type.id, entry: row, slug: row.slug };
}

function post(
  typeKey: string,
  slug: string,
  payload: Record<string, unknown>,
  opts: { cookie?: string; ip?: string } = {},
) {
  return app.inject({
    method: "POST",
    url: `/content/${typeKey}/${slug}/comments`,
    remoteAddress: opts.ip ?? randomIp(),
    ...(opts.cookie ? { headers: { cookie: opts.cookie } } : {}),
    payload,
  });
}

function read(typeKey: string, slug: string, query = "", cookie?: string, headers = {}) {
  return app.inject({
    method: "GET",
    url: `/content/${typeKey}/${slug}/comments${query}`,
    headers: { ...(cookie ? { cookie } : {}), ...headers },
  });
}

/** A comment written straight to the table, so its status and privacy are the fixture. */
function seedComment(
  entryId: string,
  over: Partial<Prisma.UgcPostUncheckedCreateInput> = {},
): Promise<{ id: string }> {
  // The rendered copy follows the source unless a scenario says otherwise: a
  // fixture whose html ignores its own body makes every "is it listed" check
  // pass against the same string.
  const bodySource = typeof over.bodySource === "string" ? over.bodySource : "seeded";
  return prisma.ugcPost.create({
    data: {
      kind: "COMMENT",
      entryId,
      status: "APPROVED",
      bodyHtml: `<p>${bodySource}</p>`,
      bodyFormat: "plain",
      authorName: "Seed",
      ...over,
      bodySource,
    },
  });
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

describe("POST /content/{typeKey}/{slug}/comments — the same route answers 201, 401 or 403 by configuration", () => {
  it("S1 201 — a member's identity comes from the account, and manual moderation holds the post", async () => {
    const user = await asUser(app, { firstName: "Jane", lastName: "Roe" });
    const { typeKey, slug, entry } = await ugcEntry(MANUAL_MEMBER);

    const res = await post(typeKey, slug, { bodySource: "A fine bag." }, { cookie: user.cookie });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().status, "manual moderation holds a fresh post").toBe("PENDING");

    const row = await prisma.ugcPost.findFirstOrThrow({ where: { entryId: entry.id } });
    expect(row.userId).toBe(user.id);
    // Never re-asked of a signed-in member (D6) — and never taken from the body.
    expect(row.authorName).toBe("Jane Roe");
    expect(row.authorEmail).toBe(user.email);
  });

  it("S2 201 — a DIFFERENT input: a guest, on an auto-moderation type, is published at once", async () => {
    const { typeKey, slug, entry } = await ugcEntry(AUTO_GUEST);

    const res = await post(typeKey, slug, {
      bodySource: "Guests may speak here.",
      authorName: "Guest Gus",
      authorEmail: "gus@example.com",
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().status).toBe("APPROVED");

    const row = await prisma.ugcPost.findFirstOrThrow({ where: { entryId: entry.id } });
    expect(row.userId, "a guest post has no account behind it").toBeNull();
    expect((await read(typeKey, slug)).json().items).toHaveLength(1);
  });

  it("S3 400 — a missing body, then an undeclared property", async () => {
    const { typeKey, slug } = await ugcEntry();
    expectValidationError(await post(typeKey, slug, { authorName: "No body" }), "bodySource");
    expectValidationError(
      await post(typeKey, slug, { bodySource: "hi", isModerator: true }),
      "isModerator",
    );
  });

  it("S4 422 — a DIFFERENT mechanism: the matrix's own required fields and email shape", async () => {
    const { typeKey, slug } = await ugcEntry(AUTO_GUEST);

    const missing = await post(typeKey, slug, { bodySource: "hi", authorName: "Gus" });
    expectError(missing, 422, "VALIDATION_FAILED");
    expect(missing.json().error.details.fields, "the matrix names the field").toHaveProperty(
      "email",
    );

    const malformed = await post(typeKey, slug, {
      bodySource: "hi",
      authorName: "Gus",
      authorEmail: "gus-at-example",
    });
    expectError(malformed, 422, "VALIDATION_FAILED");
    expect(malformed.json().error.details.fields).toHaveProperty("email");
  });

  it("S5 401 — requireLogin, with no credentials and with a garbage token", async () => {
    const { typeKey, slug } = await ugcEntry({ ...AUTO_GUEST, requireLogin: true });

    const anon = await post(typeKey, slug, { bodySource: "let me in" });
    expectError(anon, 401);
    expect(anon.json().error.details?.fields, "the guard runs ahead of the schema").toBeUndefined();

    const garbage = await app.inject({
      method: "POST",
      url: `/content/${typeKey}/${slug}/comments`,
      remoteAddress: randomIp(),
      headers: { cookie: "access_token=not-a-jwt" },
      payload: { bodySource: "let me in" },
    });
    expectError(garbage, 401);
  });

  it("S6 403 — guests refused, and a closed submission window, with different reasons", async () => {
    const closedToGuests = await ugcEntry({ ...AUTO_GUEST, allowGuests: false });
    const guest = await post(closedToGuests.typeKey, closedToGuests.slug, { bodySource: "hi" });
    expectError(guest, 403);

    const user = await asUser(app);
    const closed = await ugcEntry({ ...AUTO_GUEST, submitActive: false });
    const member = await post(
      closed.typeKey,
      closed.slug,
      { bodySource: "hi" },
      { cookie: user.cookie },
    );
    expectError(member, 403);
    expect(
      member.json().error.message,
      "a closed window and a guests-not-allowed refusal are different messages",
    ).not.toBe(guest.json().error.message);
  });

  it("S7 404 — an unknown type, an unknown slug, a type with no UGC config, and a draft entry", async () => {
    const { typeKey, slug } = await ugcEntry();
    expectError(await post(`nope-${unique()}`, slug, { bodySource: "hi" }), 404);
    expectError(await post(typeKey, `nope-${unique()}`, { bodySource: "hi" }), 404);

    const plain = await prisma.contentType.create({
      data: { key: `plain-${unique()}`, name: "Plain", kind: "COLLECTION", config: {} },
    });
    const plainEntry = await prisma.entry.create({
      data: {
        contentTypeId: plain.id,
        title: "No UGC",
        slug: `no-ugc-${unique()}`,
        status: "PUBLISHED",
        locale: "en",
        data: {},
      },
    });
    expectError(await post(plain.key, plainEntry.slug, { bodySource: "hi" }), 404);

    const draft = await ugcEntry(AUTO_GUEST, { status: "DRAFT" });
    expectError(await post(draft.typeKey, draft.slug, { bodySource: "hi" }), 404);
  });

  it("S8 201 — the round trip: what was sent is what is stored, plus what the request carried", async () => {
    const user = await asUser(app, { firstName: "Ann", lastName: "Ling" });
    const { typeKey, slug, entry } = await ugcEntry(MANUAL_MEMBER);

    const res = await post(
      typeKey,
      slug,
      { bodySource: "Line one\nLine two", authorWebsite: "https://ann.example" },
      { cookie: user.cookie, ip: "203.0.113.9" },
    );
    expect(res.statusCode, res.body).toBe(201);

    const row = await prisma.ugcPost.findFirstOrThrow({ where: { id: res.json().id } });
    expect(row.entryId).toBe(entry.id);
    expect(row.bodySource, "the source is kept exactly as typed").toBe("Line one\nLine two");
    expect(row.bodyHtml, "plain text keeps its line break as markup").toContain("<br />");
    expect(row.authorWebsite).toBe("https://ann.example");
    expect(row.ip).toBe("203.0.113.9");
    expect(row.status).toBe("PENDING");
  });

  it("S9 201 🔴 — the sanitiser is a STORAGE property: the row is what is checked (AC2)", async () => {
    const { typeKey, slug } = await ugcEntry(AUTO_GUEST);
    const payload =
      `<p>hello</p><script>alert(1)</script>` +
      `<img src=x onerror="alert(2)">` +
      `<a href="javascript:alert(3)">click</a>` +
      `<iframe src="https://evil.example"></iframe>`;

    const res = await post(typeKey, slug, {
      bodySource: payload,
      bodyFormat: "html",
      authorName: "Gus",
      authorEmail: "gus@example.com",
    });
    expect(res.statusCode, res.body).toBe(201);

    const row = await prisma.ugcPost.findFirstOrThrow({ where: { id: res.json().id } });
    for (const inert of ["<script", "onerror", "javascript:", "<iframe"]) {
      expect(row.bodyHtml, `"${inert}" survived into the stored html`).not.toContain(inert);
    }
    expect(row.bodyHtml, "the harmless part survives").toContain("hello");
    // The source is deliberately NOT sanitised — moderation and editing need it.
    expect(row.bodySource, "the source is kept verbatim, script and all").toBe(payload);

    // And the public listing serves the sanitised copy, not the source.
    const listed = await read(typeKey, slug);
    expect(listed.body).not.toContain("<script");
    expect(listed.body).not.toContain("onerror");
  });

  it("S10 201 🔴 — a duplicate body is stored SPAM, reported as the clean post was, and never listed", async () => {
    const { typeKey, slug, entry } = await ugcEntry(AUTO_GUEST);
    const body = {
      bodySource: "Best bag ever, buy now",
      authorName: "Gus",
      authorEmail: "gus@example.com",
    };
    const ip = randomIp();

    const first = await post(typeKey, slug, body, { ip });
    const second = await post(typeKey, slug, body, { ip });
    expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
    // 🔴 Inverted by #1104. This read "PENDING" and called it no oracle, but
    // the surface is auto-moderated: the FIRST post came back APPROVED, so a
    // PENDING second one was the announcement. The two responses must match.
    expect(second.json().status, "the author is told nothing — no oracle").toBe(
      first.json().status,
    );
    expect(first.json().status).toBe("APPROVED");

    const rows = await prisma.ugcPost.findMany({
      where: { entryId: entry.id },
      orderBy: { createdAt: "asc" },
    });
    expect(
      rows.map((r) => r.status),
      "the second is caught, and only the row says so",
    ).toEqual(["APPROVED", "SPAM"]);
    expect((await read(typeKey, slug)).json().items).toHaveLength(1);
  });

  it("S11 404/400 — a parent from another entry, then a reply past maxDepth", async () => {
    const a = await ugcEntry(AUTO_GUEST);
    const b = await ugcEntry(AUTO_GUEST);
    const foreign = await seedComment(b.entry.id);

    const guestBody = { authorName: "Gus", authorEmail: "gus@example.com" };
    expectError(
      await post(a.typeKey, a.slug, { bodySource: "reply", parentId: foreign.id, ...guestBody }),
      404,
    );

    // maxDepth 2: root → reply is allowed, reply → reply is not.
    const shallow = await ugcEntry({ ...AUTO_GUEST, maxDepth: 2 });
    const root = await post(shallow.typeKey, shallow.slug, { bodySource: "root", ...guestBody });
    const reply = await post(shallow.typeKey, shallow.slug, {
      bodySource: "reply",
      parentId: root.json().id,
      ...guestBody,
    });
    expect(reply.statusCode, reply.body).toBe(201);
    const tooDeep = await post(shallow.typeKey, shallow.slug, {
      bodySource: "deeper",
      parentId: reply.json().id,
      ...guestBody,
    });
    expectError(tooDeep, 400);
  });

  it("S12 201 🔴 — nothing identifying leaves in the created body: there is no response schema", async () => {
    const user = await asUser(app, { firstName: "Ann", lastName: "Ling" });
    const { typeKey, slug } = await ugcEntry(MANUAL_MEMBER);

    const res = await post(
      typeKey,
      slug,
      { bodySource: "quiet please" },
      { cookie: user.cookie, ip: "203.0.113.44" },
    );
    expect(res.statusCode, res.body).toBe(201);
    // `additionalProperties: true` strips nothing, so the map in the service is
    // the only guard. Assert over the raw text, not key by key.
    for (const [what, secret] of [
      ["the account address", user.email],
      ["the caller's id", user.id],
      ["the source address", "203.0.113.44"],
    ] as const) {
      expect(res.body, `${what} reached the response`).not.toContain(secret);
    }
    expectNoPii(res.json());
  });

  it("S13 404 — the comments feature off closes this route and leaves reviews reachable", async () => {
    const { typeKey, slug } = await ugcEntry({
      ...AUTO_GUEST,
      rating: { enabled: true, scale: 5, required: false },
    });
    await setFeature("comments", false, { id: "system" });
    try {
      const guestBody = { authorName: "Gus", authorEmail: "gus@example.com" };
      expectError(await post(typeKey, slug, { bodySource: "hi", ...guestBody }), 404);
      expectError(await read(typeKey, slug), 404);

      const review = await app.inject({
        method: "POST",
        url: `/content/${typeKey}/${slug}/reviews`,
        remoteAddress: randomIp(),
        payload: { bodySource: "hi", ...guestBody },
      });
      expect(review.statusCode, "reviews toggle independently").toBe(201);
    } finally {
      await setFeature("comments", true, { id: "system" });
    }
  });

  it("S14 429 — past the per-address window the limiter answers in the standard envelope", async () => {
    const { typeKey, slug } = await ugcEntry(AUTO_GUEST);
    const ip = "198.51.100.7";
    const guestBody = { authorName: "Gus", authorEmail: "gus@example.com" };

    const codes: number[] = [];
    for (let n = 0; n < 11; n += 1) {
      const res = await post(typeKey, slug, { bodySource: `burst ${n}`, ...guestBody }, { ip });
      codes.push(res.statusCode);
      if (res.statusCode === 429) {
        expectError(res, 429);
        break;
      }
    }
    expect(codes, "ten are allowed, the eleventh is not").toContain(429);
  });
});

describe("POST /content/{typeKey}/{slug}/comments — a private comment is the author's decision (F-074)", () => {
  it("records that the AUTHOR made it private, and a public one as nobody's choice", async () => {
    const { typeKey, slug } = await ugcEntry({ ...AUTO_GUEST, allowPrivate: true });
    const guest = { authorName: "Gus", authorEmail: "gus@example.com" };

    const hidden = await post(typeKey, slug, {
      bodySource: "for staff",
      isPrivate: true,
      ...guest,
    });
    const open = await post(typeKey, slug, { bodySource: "for all", ...guest });
    expect([hidden.statusCode, open.statusCode]).toEqual([201, 201]);

    const rows = await prisma.ugcPost.findMany({
      where: { id: { in: [hidden.json().id, open.json().id] } },
      select: { id: true, isPrivate: true, authorPrivate: true },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(hidden.json().id)).toMatchObject({ isPrivate: true, authorPrivate: true });
    expect(byId.get(open.json().id)).toMatchObject({ isPrivate: false, authorPrivate: false });
  });
});

describe("GET /content/{typeKey}/{slug}/comments — approved, public, threaded, and nothing else", () => {
  it("S1 200 — a root and its reply, nested, with the total counting roots", async () => {
    const { typeKey, slug, entry } = await ugcEntry(AUTO_GUEST);
    const root = await seedComment(entry.id, { bodySource: "root", authorName: "Root" });
    await seedComment(entry.id, {
      bodySource: "reply",
      authorName: "Rep",
      parentId: root.id,
      rootId: root.id,
    });

    const body = (await read(typeKey, slug)).json();
    expect(body.total, "a reply is not a row of the list").toBe(1);
    expect(body.items).toHaveLength(1);
    expect(body.items[0].replies).toHaveLength(1);
    expect(body.items[0].replies[0].bodyHtml).toContain("reply");
  });

  it("S2 200 — a DIFFERENT input: the sort flips, and the second page carries the second item", async () => {
    const { typeKey, slug, entry } = await ugcEntry(AUTO_GUEST);
    await seedComment(entry.id, { bodySource: "older", createdAt: new Date(Date.now() - 60_000) });
    await seedComment(entry.id, { bodySource: "newer" });

    expect((await read(typeKey, slug, "?sort=newest")).json().items[0].bodyHtml).toContain("newer");
    expect((await read(typeKey, slug, "?sort=oldest")).json().items[0].bodyHtml).toContain("older");

    const paged = (await read(typeKey, slug, "?sort=oldest&page=2&pageSize=1")).json();
    expect(paged.items).toHaveLength(1);
    expect(paged.items[0].bodyHtml).toContain("newer");
    expect(paged.total, "the total is of the whole set, not the page").toBe(2);
  });

  it("S3 200 🔴 — five ways to be invisible in public and still visible to your author (AC1)", async () => {
    const author = await asUser(app);
    const { typeKey, slug, entry } = await ugcEntry(AUTO_GUEST);
    const hidden = {
      PENDING: { status: "PENDING" as const },
      REJECTED: { status: "REJECTED" as const },
      SPAM: { status: "SPAM" as const },
      private: { status: "APPROVED" as const, isPrivate: true },
      deleted: { status: "APPROVED" as const, deletedAt: new Date() },
    };
    for (const [name, over] of Object.entries(hidden)) {
      await seedComment(entry.id, { bodySource: `hidden-${name}`, userId: author.id, ...over });
    }
    await seedComment(entry.id, { bodySource: "visible-one", userId: author.id });

    const listed = await read(typeKey, slug);
    expect(listed.json().items).toHaveLength(1);
    for (const name of Object.keys(hidden)) {
      expect(listed.body, `a ${name} comment reached the public listing`).not.toContain(
        `hidden-${name}`,
      );
    }

    // The other actor: its author still sees every one of them, under its own
    // status — except the soft-deleted one, which is gone for them too.
    const mine = await app.inject({
      method: "GET",
      url: "/me/ugc/",
      headers: { cookie: author.cookie },
    });
    expect(mine.statusCode, mine.body).toBe(200);
    const bodies = mine.json().items.map((i: { bodySource: string }) => i.bodySource);
    expect(bodies).toEqual(
      expect.arrayContaining([
        "hidden-PENDING",
        "hidden-REJECTED",
        "hidden-SPAM",
        "hidden-private",
        "visible-one",
      ]),
    );
    expect(bodies, "a soft-deleted post is gone from its author's list too").not.toContain(
      "hidden-deleted",
    );
    const statusOf = (body: string) =>
      mine.json().items.find((i: { bodySource: string }) => i.bodySource === body).status;
    // 🔴 Inverted by #1104: this surface is auto-moderated, where a clean post
    // is APPROVED — so the mask is APPROVED, and PENDING (what this read) was
    // the announcement.
    expect(statusOf("hidden-SPAM"), "SPAM is masked to its author — the anti-oracle").toBe(
      statusOf("visible-one"),
    );
  });

  it("S4 400 — the query bounds are the schema's, and each names its field", async () => {
    const { typeKey, slug } = await ugcEntry(AUTO_GUEST);
    expectValidationError(await read(typeKey, slug, "?pageSize=0"), "pageSize");
    expectValidationError(await read(typeKey, slug, "?pageSize=101"), "pageSize");
    expectValidationError(await read(typeKey, slug, "?page=0"), "page");
    expectValidationError(await read(typeKey, slug, "?sort=sideways"), "sort");
  });

  it("S5 200 — an entry nobody has commented on is an empty page, not a 404", async () => {
    const { typeKey, slug } = await ugcEntry(AUTO_GUEST);
    const body = (await read(typeKey, slug)).json();
    expect(body).toMatchObject({ items: [], total: 0, page: 1, pageSize: 20 });
  });

  it("S6 200 🔴 — display off empties the list without pretending the surface is absent", async () => {
    const { typeKey, slug, entry } = await ugcEntry({ ...AUTO_GUEST, displayActive: false });
    await seedComment(entry.id, { bodySource: "approved-and-hidden" });

    const res = await read(typeKey, slug);
    expect(res.statusCode, "a 404 here would mean 'this type takes no comments'").toBe(200);
    expect(res.json()).toMatchObject({ items: [], total: 0 });
    expect(await prisma.ugcPost.count({ where: { entryId: entry.id } })).toBe(1);
  });

  it("S7 404 — unknown type, unknown slug, a non-UGC type, a draft entry", async () => {
    const { typeKey, slug } = await ugcEntry(AUTO_GUEST);
    expectError(await read(`nope-${unique()}`, slug), 404);
    expectError(await read(typeKey, `nope-${unique()}`), 404);

    const plain = await prisma.contentType.create({
      data: { key: `plain-${unique()}`, name: "Plain", kind: "COLLECTION", config: {} },
    });
    const plainEntry = await prisma.entry.create({
      data: {
        contentTypeId: plain.id,
        title: "No UGC",
        slug: `no-ugc-${unique()}`,
        status: "PUBLISHED",
        locale: "en",
        data: {},
      },
    });
    expectError(await read(plain.key, plainEntry.slug), 404);

    const draft = await ugcEntry(AUTO_GUEST, { status: "DRAFT" });
    expectError(await read(draft.typeKey, draft.slug), 404);
  });

  it("S8 200 🔴 — the display fields leave and the contact fields do not", async () => {
    const { typeKey, slug, entry } = await ugcEntry(AUTO_GUEST);
    await seedComment(entry.id, {
      authorName: "Gus Guest",
      authorEmail: "gus-secret@example.com",
      authorMobile: "+441234567890",
      authorTel: "+441111111111",
      authorCompany: "Acme",
      authorWebsite: "https://gus.example",
      ip: "203.0.113.77",
      userAgent: "CurlBot/9",
    });

    const res = await read(typeKey, slug);
    for (const shown of ["Gus Guest", "Acme", "https://gus.example"]) {
      expect(res.body, `${shown} is a display field and should be listed`).toContain(shown);
    }
    for (const [what, secret] of [
      ["the address", "gus-secret@example.com"],
      ["the mobile", "+441234567890"],
      ["the landline", "+441111111111"],
      ["the source address", "203.0.113.77"],
      ["the user agent", "CurlBot/9"],
    ] as const) {
      expect(res.body, `${what} leaked into a public listing`).not.toContain(secret);
    }
    expect(res.json().items[0]).not.toHaveProperty("status");
    expectNoPii(res.json());
  });

  it("S9 304 — the ETag is answered, and the second read carries no body", async () => {
    const { typeKey, slug, entry } = await ugcEntry(AUTO_GUEST);
    await seedComment(entry.id);

    const first = await read(typeKey, slug);
    expect(first.headers.etag, "an ETag is the load control on a public read").toBeTruthy();
    const second = await read(typeKey, slug, "", undefined, {
      "if-none-match": String(first.headers.etag),
    });
    expect(second.statusCode).toBe(304);
    expect(second.body).toBe("");
  });

  it("S10 200/404 — the locale selects the ENTRY, and an unknown one is a 404 not a 500", async () => {
    const { typeKey, typeId, slug, entry } = await ugcEntry(AUTO_GUEST);
    await seedComment(entry.id, { bodySource: "english-comment" });
    const fa = await prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: "کیف",
        slug,
        status: "PUBLISHED",
        locale: "fa",
        data: {},
      },
    });
    await seedComment(fa.id, { bodySource: "persian-comment" });

    expect((await read(typeKey, slug, "?locale=fa")).body).toContain("persian-comment");
    expect((await read(typeKey, slug, "?locale=fa")).body).not.toContain("english-comment");
    expectError(await read(typeKey, slug, "?locale=zz"), 404);
  });

  it("S11 404 — the feature gate closes the read as well as the write", async () => {
    const { typeKey, slug, entry } = await ugcEntry(AUTO_GUEST);
    await seedComment(entry.id);
    await setFeature("comments", false, { id: "system" });
    try {
      expectError(await read(typeKey, slug), 404);
    } finally {
      await setFeature("comments", true, { id: "system" });
    }
  });
});

describe("a signed-in reader's thread is never cached for the next one (F-057)", () => {
  it("🔒 a guest's thread is public; a signed-in one, which carries their reactions, is not stored", async () => {
    const { typeKey, slug, entry } = await ugcEntry(AUTO_GUEST);
    await seedComment(entry.id);
    const user = await asUser(app);

    const guest = await read(typeKey, slug);
    const signedIn = await read(typeKey, slug, "", user.cookie);
    expect(guest.headers["cache-control"]).toBe("public, max-age=30");
    expect(signedIn.headers["cache-control"]).toBe("private, max-age=0, no-store");
    expect(String(guest.headers.vary)).toMatch(/Cookie/);
  });
});

describe("POST /content/{typeKey}/{slug}/comments — F-221: the spam screen reads the entry's organisation's limits", () => {
  it("🔴 F-221: a banned word of the entry's organisation puts the comment in SPAM, and does not for another organisation's entry", async () => {
    const strict = await prisma.organization.create({
      data: { key: `strict-${unique()}`, name: "Strict" },
    });
    await prisma.setting.create({
      data: { key: "ugc_banned_words", group: "ugc", label: "Banned words", type: "TEXTAREA" },
    });
    await prisma.organizationSetting.create({
      data: { organizationId: strict.id, key: "ugc_banned_words", value: "forbiddenword" },
    });
    const mine = await ugcEntry(AUTO_GUEST, { organizationId: strict.id });
    const other = await ugcEntry(AUTO_GUEST);
    const body = {
      bodySource: "this has forbiddenword in it",
      authorName: "Gus",
      authorEmail: "gus@example.com",
    };

    expect((await post(mine.typeKey, mine.slug, body)).statusCode).toBe(201);
    expect((await post(other.typeKey, other.slug, body)).statusCode).toBe(201);

    expect(
      (await prisma.ugcPost.findFirstOrThrow({ where: { entryId: mine.entry.id } })).status,
      "the organisation's word list applies to its own entries",
    ).toBe("SPAM");
    expect(
      (await prisma.ugcPost.findFirstOrThrow({ where: { entryId: other.entry.id } })).status,
      "and to nobody else's",
    ).toBe("APPROVED");
  });
});
