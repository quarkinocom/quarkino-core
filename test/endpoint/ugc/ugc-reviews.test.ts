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
const { asUser, asAdmin } = await import("../../helpers/actors.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");
const { setFeature } = await import("../../../src/services/features/feature-flags.service.js");

/**
 * Endpoint QA for the public review surface (M30 T30.26 / issue #595).
 *
 * `createPost` serves comments and reviews from one body of code, so the shared
 * behaviour is re-asserted here rather than trusted from the comment file: a
 * change made "for comments" lands on this route too, and two files are what
 * would catch it going wrong in only one of them.
 */

let app: FastifyInstance;

const unique = () => Math.random().toString(36).slice(2, 10);
const randomIp = () =>
  `10.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`;

/** Rating on a scale of ten, so a hard-coded "1..5" check could not pass. */
const SCALE_TEN = {
  enabled: true,
  moderation: "auto",
  allowGuests: true,
  requireLogin: false,
  rating: { enabled: true, scale: 10, required: false },
  fields: { name: "required", email: "required", text: "required", company: "optional" },
};

const RATING_REQUIRED = { ...SCALE_TEN, rating: { enabled: true, scale: 10, required: true } };

async function ugcEntry(
  config: Prisma.InputJsonObject = SCALE_TEN,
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

const GUEST_IDENTITY = { authorName: "Gus Guest", authorEmail: "gus@example.com" };

function post(
  typeKey: string,
  slug: string,
  payload: Record<string, unknown>,
  opts: { cookie?: string; ip?: string } = {},
) {
  return app.inject({
    method: "POST",
    url: `/content/${typeKey}/${slug}/reviews`,
    remoteAddress: opts.ip ?? randomIp(),
    ...(opts.cookie ? { headers: { cookie: opts.cookie } } : {}),
    payload,
  });
}

function read(typeKey: string, slug: string, query = "", cookie?: string, headers = {}) {
  return app.inject({
    method: "GET",
    url: `/content/${typeKey}/${slug}/reviews${query}`,
    headers: { ...(cookie ? { cookie } : {}), ...headers },
  });
}

function seedReview(entryId: string, over: Partial<Prisma.UgcPostUncheckedCreateInput> = {}) {
  const bodySource = typeof over.bodySource === "string" ? over.bodySource : "seeded";
  return prisma.ugcPost.create({
    data: {
      kind: "REVIEW",
      entryId,
      status: "APPROVED",
      bodyHtml: `<p>${bodySource}</p>`,
      bodyFormat: "plain",
      authorName: "Seed",
      rating: 5,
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

describe("POST /content/{typeKey}/{slug}/reviews — one per member, a configurable scale, and no threading", () => {
  it("S1 201 — a member's review is published at once and carries the account's identity", async () => {
    const user = await asUser(app, { firstName: "Ann", lastName: "Ling" });
    const { typeKey, slug, entry } = await ugcEntry(SCALE_TEN);

    const res = await post(
      typeKey,
      slug,
      { bodySource: "Sturdy.", rating: 4 },
      { cookie: user.cookie },
    );
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().status).toBe("APPROVED");

    const row = await prisma.ugcPost.findFirstOrThrow({ where: { entryId: entry.id } });
    expect(row.kind).toBe("REVIEW");
    expect(row.rating).toBe(4);
    expect(row.authorEmail).toBe(user.email);

    // Pre-fill is per FIELD, not per actor: an account with no name on it is
    // asked for one like a guest, and supplying it in the body is accepted.
    const nameless = await asUser(app);
    const second = await ugcEntry(SCALE_TEN);
    const refused = await post(
      second.typeKey,
      second.slug,
      { bodySource: "hi", rating: 3 },
      { cookie: nameless.cookie },
    );
    expectError(refused, 422);
    expect(refused.json().error.details.fields).toHaveProperty("name");
    const supplied = await post(
      second.typeKey,
      second.slug,
      { bodySource: "hi", rating: 3, authorName: "Typed By Hand" },
      { cookie: nameless.cookie },
    );
    expect(supplied.statusCode, supplied.body).toBe(201);
    expect(
      (await prisma.ugcPost.findFirstOrThrow({ where: { id: supplied.json().id } })).authorEmail,
      "the email is still taken from the account, never re-asked",
    ).toBe(nameless.email);
  });

  it("S2 201 — a DIFFERENT input: a guest, the top of a ten-point scale, no title", async () => {
    const { typeKey, slug, entry } = await ugcEntry(SCALE_TEN);

    const res = await post(typeKey, slug, {
      bodySource: "Ten out of ten.",
      rating: 10,
      ...GUEST_IDENTITY,
    });
    expect(res.statusCode, res.body).toBe(201);

    const row = await prisma.ugcPost.findFirstOrThrow({ where: { entryId: entry.id } });
    expect(row.rating, "the scale is configuration, not a constant").toBe(10);
    expect(row.title).toBeNull();
  });

  it("S3 409 🔴 — a member may review an entry once (AC3)", async () => {
    const user = await asUser(app, { firstName: "Ann", lastName: "Ling" });
    const { typeKey, slug, entry } = await ugcEntry(SCALE_TEN);

    expect(
      (await post(typeKey, slug, { bodySource: "First.", rating: 8 }, { cookie: user.cookie }))
        .statusCode,
    ).toBe(201);
    const second = await post(
      typeKey,
      slug,
      { bodySource: "Second.", rating: 2 },
      { cookie: user.cookie },
    );
    expectError(second, 409);
    expect(
      await prisma.ugcPost.count({ where: { entryId: entry.id, kind: "REVIEW" } }),
      "the refusal must not have written a row",
    ).toBe(1);

    // The rule is per ENTRY, not per type: the same member may review a sibling.
    const other = await prisma.entry.create({
      data: {
        contentTypeId: (await prisma.contentType.findFirstOrThrow({ where: { key: typeKey } })).id,
        title: "Another bag",
        slug: `bag-${unique()}`,
        status: "PUBLISHED",
        locale: "en",
        data: {},
      },
    });
    expect(
      (
        await post(
          typeKey,
          other.slug,
          { bodySource: "Different thing.", rating: 9 },
          { cookie: user.cookie },
        )
      ).statusCode,
    ).toBe(201);
  });

  it("S4 201 🔴 — the one-per-entry rule is identity-bound, so a guest is not counted", async () => {
    const { typeKey, slug, entry } = await ugcEntry(SCALE_TEN);
    // Deliberately pinned, not a defect: keying a guest on email invites a typo
    // to lock a reviewer out and an attacker to enumerate who has reviewed; an
    // IP key punishes a household. A change here should be a decision, and this
    // row is what makes it visible.
    const first = await post(typeKey, slug, {
      bodySource: "Guest one.",
      rating: 9,
      ...GUEST_IDENTITY,
    });
    const second = await post(typeKey, slug, {
      bodySource: "Guest two.",
      rating: 1,
      ...GUEST_IDENTITY,
    });
    expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
    expect(await prisma.ugcPost.count({ where: { entryId: entry.id } })).toBe(2);
  });

  it("S5 422 — a rating past the configured scale, and a missing one where it is required", async () => {
    const ten = await ugcEntry(SCALE_TEN);
    const over = await post(ten.typeKey, ten.slug, {
      bodySource: "hi",
      rating: 11,
      ...GUEST_IDENTITY,
    });
    expectError(over, 422);
    expect(over.json().error.details.fields).toHaveProperty("rating");

    const required = await ugcEntry(RATING_REQUIRED);
    const missing = await post(required.typeKey, required.slug, {
      bodySource: "hi",
      ...GUEST_IDENTITY,
    });
    expectError(missing, 422);
    expect(missing.json().error.details.fields).toHaveProperty("rating");
  });

  it("S6 400 — no body, an undeclared property, and a review that tries to be a reply", async () => {
    const { typeKey, slug, entry } = await ugcEntry(SCALE_TEN);
    expectValidationError(await post(typeKey, slug, { ...GUEST_IDENTITY }), "bodySource");
    expectValidationError(
      await post(typeKey, slug, { bodySource: "hi", isOfficial: true, ...GUEST_IDENTITY }),
      "isOfficial",
    );

    const parent = await seedReview(entry.id);
    const threaded = await post(typeKey, slug, {
      bodySource: "hi",
      parentId: parent.id,
      ...GUEST_IDENTITY,
    });
    expectError(threaded, 400);
  });

  it("S7 401 — requireLogin, with no credentials and with a garbage token", async () => {
    const { typeKey, slug } = await ugcEntry({ ...SCALE_TEN, requireLogin: true });
    const anon = await post(typeKey, slug, { bodySource: "hi", ...GUEST_IDENTITY });
    expectError(anon, 401);
    expect(anon.json().error.details?.fields).toBeUndefined();

    const garbage = await app.inject({
      method: "POST",
      url: `/content/${typeKey}/${slug}/reviews`,
      remoteAddress: randomIp(),
      headers: { cookie: "access_token=not-a-jwt" },
      payload: { bodySource: "hi" },
    });
    expectError(garbage, 401);
  });

  it("S8 403 — guests refused, then a closed submission window", async () => {
    const noGuests = await ugcEntry({ ...SCALE_TEN, allowGuests: false });
    expectError(await post(noGuests.typeKey, noGuests.slug, { bodySource: "hi" }), 403);

    const user = await asUser(app, { firstName: "Ann", lastName: "Ling" });
    const closed = await ugcEntry({ ...SCALE_TEN, submitActive: false });
    expectError(
      await post(closed.typeKey, closed.slug, { bodySource: "hi" }, { cookie: user.cookie }),
      403,
    );
  });

  it("S9 404 — unknown type, unknown slug, a non-UGC type, a draft entry", async () => {
    const { typeKey, slug } = await ugcEntry(SCALE_TEN);
    expectError(await post(`nope-${unique()}`, slug, { bodySource: "hi", ...GUEST_IDENTITY }), 404);
    expectError(
      await post(typeKey, `nope-${unique()}`, { bodySource: "hi", ...GUEST_IDENTITY }),
      404,
    );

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
    expectError(
      await post(plain.key, plainEntry.slug, { bodySource: "hi", ...GUEST_IDENTITY }),
      404,
    );

    const draft = await ugcEntry(SCALE_TEN, { status: "DRAFT" });
    expectError(
      await post(draft.typeKey, draft.slug, { bodySource: "hi", ...GUEST_IDENTITY }),
      404,
    );
  });

  it("S10 201 🔴 — the round trip, sanitiser included: the row is what is checked (AC2)", async () => {
    const { typeKey, slug } = await ugcEntry(SCALE_TEN);
    const payload = `<b>good</b><script>alert(1)</script><a href="javascript:alert(2)">x</a>`;

    const res = await post(typeKey, slug, {
      bodySource: payload,
      bodyFormat: "html",
      rating: 7,
      ...GUEST_IDENTITY,
      authorCompany: "Acme",
    });
    expect(res.statusCode, res.body).toBe(201);

    const row = await prisma.ugcPost.findFirstOrThrow({ where: { id: res.json().id } });
    expect(row.kind).toBe("REVIEW");
    expect(row.rating).toBe(7);
    expect(row.authorCompany).toBe("Acme");
    expect(row.bodySource, "the source is kept verbatim").toBe(payload);
    for (const inert of ["<script", "javascript:"]) {
      expect(row.bodyHtml, `"${inert}" survived into the stored html`).not.toContain(inert);
    }
    expect(row.bodyHtml, "the safe markup survives").toContain("<b>good</b>");
  });

  it("S11 201 🔴 — nothing identifying leaves in the created body", async () => {
    const user = await asUser(app, { firstName: "Ann", lastName: "Ling" });
    const { typeKey, slug } = await ugcEntry(SCALE_TEN);

    const res = await post(
      typeKey,
      slug,
      { bodySource: "quiet", rating: 3 },
      { cookie: user.cookie, ip: "203.0.113.55" },
    );
    expect(res.statusCode, res.body).toBe(201);
    for (const [what, secret] of [
      ["the account address", user.email],
      ["the caller's id", user.id],
      ["the source address", "203.0.113.55"],
    ] as const) {
      expect(res.body, `${what} reached the response`).not.toContain(secret);
    }
    expectNoPii(res.json());
  });

  it("S12 404 — the two features toggle independently, in both directions", async () => {
    const { typeKey, slug } = await ugcEntry(SCALE_TEN);
    await setFeature("reviews", false, { id: "system" });
    try {
      expectError(await post(typeKey, slug, { bodySource: "hi", ...GUEST_IDENTITY }), 404);
      expectError(await read(typeKey, slug), 404);
      const comment = await app.inject({
        method: "POST",
        url: `/content/${typeKey}/${slug}/comments`,
        remoteAddress: randomIp(),
        payload: { bodySource: "hi", ...GUEST_IDENTITY },
      });
      expect(comment.statusCode, "comments are untouched").toBe(201);
    } finally {
      await setFeature("reviews", true, { id: "system" });
    }
  });

  it("S13 429 — past the per-address window the limiter answers in the standard envelope", async () => {
    const { typeKey, slug } = await ugcEntry(SCALE_TEN);
    const ip = "198.51.100.31";
    const codes: number[] = [];
    for (let n = 0; n < 11; n += 1) {
      const res = await post(
        typeKey,
        slug,
        { bodySource: `burst ${n}`, ...GUEST_IDENTITY },
        { ip },
      );
      codes.push(res.statusCode);
      if (res.statusCode === 429) {
        expectError(res, 429);
        break;
      }
    }
    expect(codes).toContain(429);
  });
});

describe("GET /content/{typeKey}/{slug}/reviews — the list, and the aggregate that can be wrong on its own", () => {
  it("S1 200 — a star-less review is listed but does not move the average", async () => {
    const { typeKey, slug, entry } = await ugcEntry(SCALE_TEN);
    await seedReview(entry.id, { bodySource: "four", rating: 4 });
    await seedReview(entry.id, { bodySource: "eight", rating: 8 });
    await seedReview(entry.id, { bodySource: "words only", rating: null });

    const body = (await read(typeKey, slug)).json();
    expect(body.items, "a review without a star is still a review").toHaveLength(3);
    expect(body.total).toBe(3);
    expect(body.summary.count, "count is of RATED reviews, not of reviews").toBe(2);
    expect(body.summary.average).toBe(6);
    expect(body.summary.breakdown).toEqual({ 4: 1, 8: 1 });
  });

  it("S2 200 — a DIFFERENT input: sort=top orders by rating, sort=helpful by likes", async () => {
    const { typeKey, slug, entry } = await ugcEntry(SCALE_TEN);
    await seedReview(entry.id, { bodySource: "top-rated", rating: 10, likeCount: 0 });
    await seedReview(entry.id, { bodySource: "most-liked", rating: 2, likeCount: 12 });

    expect((await read(typeKey, slug, "?sort=top")).json().items[0].bodyHtml).toContain(
      "top-rated",
    );
    expect((await read(typeKey, slug, "?sort=helpful")).json().items[0].bodyHtml).toContain(
      "most-liked",
    );
  });

  it("S3 200 🔴 — a held, a rejected and a private review reach neither the list NOR the aggregate (AC1)", async () => {
    // Four authors: one account holds one live review of an entry (F-376).
    const author = await asUser(app);
    const { typeKey, slug, entry } = await ugcEntry(SCALE_TEN);
    await seedReview(entry.id, {
      bodySource: "approved-one",
      rating: 6,
      userId: (await asUser(app)).id,
    });
    await seedReview(entry.id, {
      bodySource: "held-one",
      rating: 10,
      status: "PENDING",
      userId: author.id,
    });
    await seedReview(entry.id, {
      bodySource: "rejected-one",
      rating: 10,
      status: "REJECTED",
      userId: (await asUser(app)).id,
    });
    await seedReview(entry.id, {
      bodySource: "private-one",
      rating: 10,
      isPrivate: true,
      userId: (await asUser(app)).id,
    });

    const res = await read(typeKey, slug);
    const body = res.json();
    expect(body.items).toHaveLength(1);
    for (const hidden of ["held-one", "rejected-one", "private-one"]) {
      expect(res.body, `${hidden} reached a public read`).not.toContain(hidden);
    }
    // The aggregate is TWO more queries with the same four-part filter, which is
    // where a moderation rule goes missing on one side only.
    expect(body.summary, "a held ten must not move the stars").toMatchObject({
      average: 6,
      count: 1,
      breakdown: { 6: 1 },
    });

    const mine = await app.inject({
      method: "GET",
      url: "/me/ugc/",
      headers: { cookie: author.cookie },
    });
    // The author of the held review still sees it among their own.
    expect(mine.json().items).toHaveLength(1);
  });

  it("S4 400 — the query bounds are the schema's, and each names its field", async () => {
    const { typeKey, slug } = await ugcEntry(SCALE_TEN);
    expectValidationError(await read(typeKey, slug, "?pageSize=101"), "pageSize");
    expectValidationError(await read(typeKey, slug, "?page=0"), "page");
    expectValidationError(await read(typeKey, slug, "?sort=best"), "sort");
  });

  it("S5 200 — an unreviewed entry answers with an empty aggregate, not a null one", async () => {
    const { typeKey, slug } = await ugcEntry(SCALE_TEN);
    const body = (await read(typeKey, slug)).json();
    expect(body).toMatchObject({ items: [], total: 0 });
    expect(body.summary).toEqual({ average: null, count: 0, breakdown: {} });
  });

  it("S6 200 — display off withdraws the LIST and the STARS together", async () => {
    const { typeKey, slug, entry } = await ugcEntry({ ...SCALE_TEN, displayActive: false });
    await seedReview(entry.id, { bodySource: "approved-and-hidden", rating: 9 });

    const res = await read(typeKey, slug);
    expect(res.statusCode, "a 404 here would mean 'this type takes no reviews'").toBe(200);
    const body = res.json();
    expect(body.items, "the list is withdrawn").toEqual([]);

    /*
     * 🔴 #899, and this line used to assert the opposite. The aggregate was
     * computed ABOVE the display check and returned regardless, so an operator
     * who switched reviews off withdrew the opinions and kept publishing the
     * average — `{average: 9, count: 1}` from a review nobody could see.
     *
     * The withdrawn summary is deliberately the same one an entry with no
     * reviews answers with (S5), so the switch discloses nothing about what is
     * behind it: "off" and "none yet" are one answer to a reader.
     */
    expect(body.summary, "the aggregate is withdrawn with the list").toEqual({
      average: null,
      count: 0,
      breakdown: {},
    });
    expect(await prisma.ugcPost.count({ where: { entryId: entry.id } })).toBe(1);
  });

  it("S7 404 — unknown type, unknown slug, a non-UGC type, a draft entry", async () => {
    const { typeKey, slug } = await ugcEntry(SCALE_TEN);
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

    const draft = await ugcEntry(SCALE_TEN, { status: "DRAFT" });
    expectError(await read(draft.typeKey, draft.slug), 404);
  });

  it("S8 200 🔴 — the display fields leave and the contact fields do not", async () => {
    const { typeKey, slug, entry } = await ugcEntry(SCALE_TEN);
    await seedReview(entry.id, {
      authorName: "Gus Guest",
      authorEmail: "gus-secret@example.com",
      authorMobile: "+441234567890",
      authorCompany: "Acme",
      ip: "203.0.113.88",
      userAgent: "CurlBot/9",
    });

    const res = await read(typeKey, slug);
    expect(res.body).toContain("Gus Guest");
    for (const [what, secret] of [
      ["the address", "gus-secret@example.com"],
      ["the mobile", "+441234567890"],
      ["the source address", "203.0.113.88"],
      ["the user agent", "CurlBot/9"],
    ] as const) {
      expect(res.body, `${what} leaked into a public listing`).not.toContain(secret);
    }
    expectNoPii(res.json());
  });

  it("S9 200 — a signed-in viewer sees their own reaction, and only their own", async () => {
    const viewer = await asUser(app);
    const somebodyElse = await asUser(app);
    const { typeKey, slug, entry } = await ugcEntry(SCALE_TEN);
    const liked = await seedReview(entry.id, { bodySource: "liked-one", likeCount: 2 });
    const untouched = await seedReview(entry.id, { bodySource: "untouched-one" });
    await prisma.ugcReaction.create({ data: { postId: liked.id, userId: viewer.id, value: 1 } });
    await prisma.ugcReaction.create({
      data: { postId: untouched.id, userId: somebodyElse.id, value: 1 },
    });

    const asViewer = (await read(typeKey, slug, "", viewer.cookie)).json().items;
    const byId = Object.fromEntries(
      asViewer.map((i: { id: string; myReaction: number }) => [i.id, i.myReaction]),
    );
    expect(byId[liked.id]).toBe(1);
    expect(byId[untouched.id], "somebody else's reaction is not mine").toBe(0);

    const asGuestBody = (await read(typeKey, slug)).json().items;
    expect(asGuestBody.every((i: { myReaction: number }) => i.myReaction === 0)).toBe(true);
  });

  it("S10 304 — the ETag is answered, and the second read carries no body", async () => {
    const { typeKey, slug, entry } = await ugcEntry(SCALE_TEN);
    await seedReview(entry.id);

    const first = await read(typeKey, slug);
    expect(first.headers.etag).toBeTruthy();
    const second = await read(typeKey, slug, "", undefined, {
      "if-none-match": String(first.headers.etag),
    });
    expect(second.statusCode).toBe(304);
    expect(second.body).toBe("");
  });

  it("S11 200/404 — the locale selects the ENTRY, and an unknown one is a 404 not a 500", async () => {
    const { typeKey, typeId, slug, entry } = await ugcEntry(SCALE_TEN);
    await seedReview(entry.id, { bodySource: "english-review" });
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
    await seedReview(fa.id, { bodySource: "persian-review" });

    const persian = await read(typeKey, slug, "?locale=fa");
    expect(persian.body).toContain("persian-review");
    expect(persian.body).not.toContain("english-review");
    expectError(await read(typeKey, slug, "?locale=zz"), 404);
  });
});

describe("GET /content/{typeKey}/{slug}/reviews — F-220: an answer to a review is shown under it", () => {
  const answer = (cookie: string, id: string, bodySource: string) =>
    app.inject({
      method: "POST",
      url: `/admin/ugc/${id}/reply`,
      headers: { cookie },
      payload: { bodySource },
    });

  it("🔴 F-220: the official reply an operator wrote appears under its review, marked official", async () => {
    const mod = await asAdmin(app, ["ugc:manage"]);
    const { typeKey, slug, entry } = await ugcEntry(SCALE_TEN);
    const review = await seedReview(entry.id, { bodySource: "Too small." });
    const written = await answer(mod.cookie, review.id, "Thank you, a larger size is coming.");
    expect(written.statusCode, written.body).toBe(201);

    const res = await read(typeKey, slug);
    expect(res.statusCode, res.body).toBe(200);
    const [item] = res.json().items;
    expect(item.id).toBe(review.id);
    expect(item.replies, "the answer is accepted and mailed, so it must be shown").toHaveLength(1);
    expect(item.replies[0].bodyHtml).toContain("Thank you, a larger size is coming.");
    expect(item.replies[0].isOfficial).toBe(true);
    expect(res.json().total, "a reply is not another review").toBe(1);
  });

  it("an answer that is private or still waiting is not shown to a reader", async () => {
    const { typeKey, slug, entry } = await ugcEntry(SCALE_TEN);
    const review = await seedReview(entry.id);
    const base = {
      kind: "COMMENT" as const,
      entryId: entry.id,
      parentId: review.id,
      rootId: review.id,
      bodySource: "hidden",
      bodyHtml: "<p>hidden</p>",
      bodyFormat: "plain",
      isOfficial: true,
    };
    await prisma.ugcPost.create({ data: { ...base, status: "APPROVED", isPrivate: true } });
    await prisma.ugcPost.create({ data: { ...base, status: "PENDING" } });
    await prisma.ugcPost.create({ data: { ...base, status: "SPAM" } });

    const [item] = (await read(typeKey, slug)).json().items;
    expect(item.replies ?? [], "nothing a reader may not see").toEqual([]);
  });

  it("a review without an answer has no replies key", async () => {
    const { typeKey, slug, entry } = await ugcEntry(SCALE_TEN);
    await seedReview(entry.id);
    const [item] = (await read(typeKey, slug)).json().items;
    expect(item.replies).toBeUndefined();
  });
});
