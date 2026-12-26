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

/**
 * Endpoint QA for the two lightweight engagement actions (M30 T30.27 / #596).
 *
 * Both are cheap to spam, so the load-bearing assertions are about ROWS: one
 * reaction per (post, viewer) whatever the sequence of calls, and one report
 * per (post, reporter) enforced by a constraint rather than a read-then-write.
 */

let app: FastifyInstance;
const unique = () => Math.random().toString(36).slice(2, 10);
const randomIp = () =>
  `10.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`;

async function ugcEntry() {
  const type = await prisma.contentType.create({
    data: {
      key: `product-${unique()}`,
      name: "Product",
      kind: "COLLECTION",
      config: {
        ugc: {
          enabled: true,
          moderation: "auto",
          allowGuests: true,
          fields: { name: "required", email: "required", text: "required" },
        },
      },
    },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "A bag",
      slug: `bag-${unique()}`,
      status: "PUBLISHED",
      locale: "en",
      data: {},
    },
  });
  return { typeKey: type.key, slug: entry.slug, entry };
}

function seedPost(
  entryId: string,
  over: Partial<Prisma.UgcPostUncheckedCreateInput> = {},
): Promise<{ id: string }> {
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

const react = (id: string, body: Record<string, unknown>, cookie?: string, ip = randomIp()) =>
  app.inject({
    method: "POST",
    url: `/ugc/${id}/react`,
    remoteAddress: ip,
    ...(cookie ? { headers: { cookie } } : {}),
    payload: body,
  });

const report = (id: string, body: Record<string, unknown>, cookie?: string, ip = randomIp()) =>
  app.inject({
    method: "POST",
    url: `/ugc/${id}/report`,
    remoteAddress: ip,
    ...(cookie ? { headers: { cookie } } : {}),
    payload: body,
  });

const rowsFor = (postId: string, userId: string) =>
  prisma.ugcReaction.count({ where: { postId, userId } });

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

describe("POST /ugc/{id}/react — one row per viewer, and the counters are recomputed from it", () => {
  it("S1 200 — a like returns the fresh counts and the caller's own reaction", async () => {
    const viewer = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id);

    const res = await react(post.id, { value: 1 }, viewer.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ likeCount: 1, dislikeCount: 0, myReaction: 1 });
    expect(await rowsFor(post.id, viewer.id)).toBe(1);
  });

  it("S2 200 🔴 — the same like twice is one row and one like, not two of either (AC1)", async () => {
    const viewer = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id);

    await react(post.id, { value: 1 }, viewer.cookie);
    const second = await react(post.id, { value: 1 }, viewer.cookie);
    expect(second.json()).toEqual({ likeCount: 1, dislikeCount: 0, myReaction: 1 });
    // The row count is the real assertion: an insert-per-call would leave two
    // rows behind a count that a later recount would suddenly disagree with.
    expect(await rowsFor(post.id, viewer.id), "a second like must not be a second row").toBe(1);
    expect(
      (await prisma.ugcPost.findFirstOrThrow({ where: { id: post.id } })).likeCount,
      "and the cached counter agrees with the rows",
    ).toBe(1);
  });

  it("S3 200 🔴 — a like then a dislike REPLACES: one row, and never 1 and 1 (AC1)", async () => {
    const viewer = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id);

    await react(post.id, { value: 1 }, viewer.cookie);
    const flipped = await react(post.id, { value: -1 }, viewer.cookie);
    expect(flipped.json()).toEqual({ likeCount: 0, dislikeCount: 1, myReaction: -1 });
    expect(await rowsFor(post.id, viewer.id), "the row was updated, not added to").toBe(1);

    const row = await prisma.ugcPost.findFirstOrThrow({ where: { id: post.id } });
    expect([row.likeCount, row.dislikeCount], "counters recomputed, not incremented").toEqual([
      0, 1,
    ]);
  });

  it("S4 200 — a DIFFERENT input: value 0 deletes the row rather than storing a zero", async () => {
    const viewer = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id);

    await react(post.id, { value: 1 }, viewer.cookie);
    const cleared = await react(post.id, { value: 0 }, viewer.cookie);
    expect(cleared.json()).toEqual({ likeCount: 0, dislikeCount: 0, myReaction: 0 });
    expect(
      await rowsFor(post.id, viewer.id),
      "a stored zero would keep the pair alive for a future groupBy",
    ).toBe(0);

    // And clearing what was never set is the same answer, not a 404.
    const again = await react(post.id, { value: 0 }, viewer.cookie);
    expect(again.json()).toEqual({ likeCount: 0, dislikeCount: 0, myReaction: 0 });
  });

  it("S5 200 — two accounts accumulate, and each is told only their own reaction", async () => {
    const one = await asUser(app);
    const two = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id);

    await react(post.id, { value: 1 }, one.cookie);
    const second = await react(post.id, { value: -1 }, two.cookie);
    expect(second.json()).toEqual({ likeCount: 1, dislikeCount: 1, myReaction: -1 });

    const back = await react(post.id, { value: 1 }, one.cookie);
    expect(back.json().myReaction, "still mine, not the last caller's").toBe(1);
    expect(await prisma.ugcReaction.count({ where: { postId: post.id } })).toBe(2);
  });

  it("S6 400 — the value is an enum of three, and the body is required", async () => {
    const viewer = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id);

    expectValidationError(await react(post.id, { value: 2 }, viewer.cookie), "value");
    expectValidationError(await react(post.id, { value: "1" }, viewer.cookie), "value");
    expectValidationError(await react(post.id, {}, viewer.cookie), "value");
  });

  it("S7 401 — a guest cannot react, with no credentials and with a garbage token", async () => {
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id);

    const anon = await react(post.id, { value: 1 });
    expectError(anon, 401);
    expect(anon.json().error.details?.fields, "the guard runs ahead of the schema").toBeUndefined();
    expectError(await react(post.id, { value: 1 }, "access_token=not-a-jwt"), 401);
    expect(await prisma.ugcReaction.count()).toBe(0);
  });

  it("S8 404 🔴 — you may only react to what is publicly visible", async () => {
    const viewer = await asUser(app);
    const { entry } = await ugcEntry();
    const invisible = {
      pending: await seedPost(entry.id, { status: "PENDING" }),
      private: await seedPost(entry.id, { isPrivate: true }),
      deleted: await seedPost(entry.id, { deletedAt: new Date() }),
    };

    for (const [what, post] of Object.entries(invisible)) {
      const res = await react(post.id, { value: 1 }, viewer.cookie);
      expectError(res, 404);
      expect(res.statusCode, `a ${what} post answered something other than 404`).toBe(404);
    }
    expectError(await react(`missing-${unique()}`, { value: 1 }, viewer.cookie), 404);
    expect(await prisma.ugcReaction.count(), "no row was written by any refusal").toBe(0);
  });

  it("S9 429 — past the per-minute window the limiter answers in the standard envelope", async () => {
    const viewer = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id);
    const ip = "198.51.100.61";

    let limited = false;
    for (let n = 0; n < 61 && !limited; n += 1) {
      const res = await react(post.id, { value: n % 2 === 0 ? 1 : -1 }, viewer.cookie, ip);
      if (res.statusCode === 429) {
        expectError(res, 429);
        limited = true;
      }
    }
    expect(limited, "sixty a minute, and the sixty-first is refused").toBe(true);
  });

  it("S10 200 — the response schema is closed, unlike almost every other on this surface", async () => {
    const viewer = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id);

    const res = await react(post.id, { value: 1 }, viewer.cookie);
    expect(Object.keys(res.json()).sort()).toEqual(["dislikeCount", "likeCount", "myReaction"]);
    expectNoPii(res.json());
  });
});

describe("POST /ugc/{id}/report — one per reporter, enforced by a constraint", () => {
  it("S1 201 — a member reports somebody else's post, and the reason is stored", async () => {
    const author = await asUser(app);
    const reporter = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, { userId: author.id });

    const res = await report(post.id, { reason: "abusive language" }, reporter.cookie);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toEqual({ reported: true });

    const row = await prisma.ugcReport.findFirstOrThrow({ where: { postId: post.id } });
    expect(row.reporterId).toBe(reporter.id);
    expect(row.reason).toBe("abusive language");
    expect((await prisma.ugcPost.findFirstOrThrow({ where: { id: post.id } })).reportCount).toBe(1);
  });

  it("S2 409 🔴 — the same reporter cannot inflate the count (AC2)", async () => {
    const author = await asUser(app);
    const reporter = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, { userId: author.id });

    await report(post.id, { reason: "first" }, reporter.cookie);
    expectError(await report(post.id, { reason: "second" }, reporter.cookie), 409);

    expect(await prisma.ugcReport.count({ where: { postId: post.id } })).toBe(1);
    expect(
      (await prisma.ugcPost.findFirstOrThrow({ where: { id: post.id } })).reportCount,
      "the cached count is recomputed from the rows, so it cannot drift on a refusal",
    ).toBe(1);
    expect(
      (await prisma.ugcReport.findFirstOrThrow({ where: { postId: post.id } })).reason,
      "and the first reason stands — the duplicate did not overwrite it",
    ).toBe("first");
  });

  it("S3 201 — a DIFFERENT input: no reason at all, from a second account", async () => {
    const author = await asUser(app);
    const reporter = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, { userId: author.id });

    const res = await report(post.id, {}, reporter.cookie);
    expect(res.statusCode, res.body).toBe(201);
    expect(
      (await prisma.ugcReport.findFirstOrThrow({ where: { postId: post.id } })).reason,
      "a report is not refused for having no words",
    ).toBe("unspecified");
  });

  it("S4 400 — a member cannot report their own post", async () => {
    const author = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, { userId: author.id });

    expectError(await report(post.id, { reason: "mine" }, author.cookie), 400);
    expect(await prisma.ugcReport.count()).toBe(0);
    expect((await prisma.ugcPost.findFirstOrThrow({ where: { id: post.id } })).reportCount).toBe(0);
  });

  it("S5 200 🔴 — no read a member can reach names the reporter, or counts them (AC2)", async () => {
    const author = await asUser(app);
    const reporter = await asUser(app, { firstName: "Rita", lastName: "Porter" });
    const { typeKey, slug, entry } = await ugcEntry();
    const post = await seedPost(entry.id, { userId: author.id, bodySource: "the reported post" });

    expect(
      (await report(post.id, { reason: "a private accusation" }, reporter.cookie)).statusCode,
    ).toBe(201);

    const surfaces = {
      "the public comment list": await app.inject({
        method: "GET",
        url: `/content/${typeKey}/${slug}/comments`,
      }),
      "the public review list": await app.inject({
        method: "GET",
        url: `/content/${typeKey}/${slug}/reviews`,
      }),
      "the author's own list": await app.inject({
        method: "GET",
        url: "/me/ugc/",
        headers: { cookie: author.cookie },
      }),
    };

    for (const [where, res] of Object.entries(surfaces)) {
      for (const [what, secret] of [
        ["the reporter's id", reporter.id],
        ["the reporter's address", reporter.email],
        ["the reason", "a private accusation"],
      ] as const) {
        expect(res.body, `${what} reached ${where}`).not.toContain(secret);
      }
      // A visible count would let an author watch reports arrive and infer who
      // is reading — the reporter stays anonymous only if the tally does too.
      expect(res.body, `a report tally reached ${where}`).not.toContain("reportCount");
      expectNoPii(res.json());
    }
  });

  it("S6 201 🔴 — crossing the threshold holds the post, and tells ops once", async () => {
    const author = await asUser(app);
    const { typeKey, slug, entry } = await ugcEntry();
    const post = await seedPost(entry.id, { userId: author.id, bodySource: "held-by-reports" });

    const read = () =>
      app
        .inject({ method: "GET", url: `/content/${typeKey}/${slug}/comments` })
        .then((r) => r.json());
    expect((await read()).items, "public before the reports").toHaveLength(1);

    for (let n = 0; n < 3; n += 1) {
      const reporter = await asUser(app);
      expect((await report(post.id, { reason: `report ${n}` }, reporter.cookie)).statusCode).toBe(
        201,
      );
    }

    const row = await prisma.ugcPost.findFirstOrThrow({ where: { id: post.id } });
    expect(row.status, "the default threshold is three").toBe("PENDING");
    expect(row.moderationNote, "and the hold says why it happened").toContain("3");
    expect(row.reportCount).toBe(3);
    expect(
      (await read()).items,
      "an auto-held post looks like one that was never approved",
    ).toHaveLength(0);

    const opsAlerts = mockNotify.notify.mock.calls.filter((c) => c[0] === "ugc.reported.ops");
    expect(opsAlerts, "ops is alerted, once").toHaveLength(1);
  });

  it("S12 🔴 a post approved and held a second time tells ops again (#341)", async () => {
    const author = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, { userId: author.id });
    const holdIt = async () => {
      for (let n = 0; n < 3; n += 1) {
        const reporter = await asUser(app);
        expect((await report(post.id, { reason: "again" }, reporter.cookie)).statusCode).toBe(201);
      }
      expect((await prisma.ugcPost.findUniqueOrThrow({ where: { id: post.id } })).status).toBe(
        "PENDING",
      );
    };
    await holdIt();
    const { resolveReportsForPost } =
      await import("../../../src/repositories/ugc/ugc-report.repository.js");
    await prisma.ugcPost.update({ where: { id: post.id }, data: { status: "APPROVED" } });
    await resolveReportsForPost(post.id);
    await holdIt();

    // The notifier drops a key it has seen, so a mail is a key of its own.
    const keys = mockNotify.notify.mock.calls
      .filter((c) => c[0] === "ugc.reported.ops")
      .map((c) => (c[2] as { dedupeKey: string }).dedupeKey);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
  });

  it("S7 400 — a reason longer than the schema allows", async () => {
    const author = await asUser(app);
    const reporter = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, { userId: author.id });

    expectValidationError(
      await report(post.id, { reason: "x".repeat(501) }, reporter.cookie),
      "reason",
    );
    expect(await prisma.ugcReport.count()).toBe(0);
  });

  it("S8 401 — a guest cannot report, with no credentials and with a garbage token", async () => {
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id);
    expectError(await report(post.id, { reason: "hi" }), 401);
    expectError(await report(post.id, { reason: "hi" }, "access_token=not-a-jwt"), 401);
    expect(await prisma.ugcReport.count()).toBe(0);
  });

  it("S9 404 — an unknown id, then a soft-deleted post", async () => {
    const reporter = await asUser(app);
    const { entry } = await ugcEntry();
    const deleted = await seedPost(entry.id, { deletedAt: new Date() });

    expectError(await report(`missing-${unique()}`, { reason: "hi" }, reporter.cookie), 404);
    expectError(await report(deleted.id, { reason: "hi" }, reporter.cookie), 404);
  });

  it("S10 201 🔴 — reporting does NOT require public visibility, unlike reacting", async () => {
    const author = await asUser(app);
    const reporter = await asUser(app);
    const { entry } = await ugcEntry();
    const held = await seedPost(entry.id, { userId: author.id, status: "PENDING" });

    // Pinned, not filed: a held post is shown to its author and reachable from a
    // moderator's link, and its id is not otherwise discoverable. The asymmetry
    // with `react`, which 404s on the same post, is deliberate enough to record.
    expect((await report(held.id, { reason: "still bad" }, reporter.cookie)).statusCode).toBe(201);
    expect((await react(held.id, { value: 1 }, reporter.cookie)).statusCode).toBe(404);
  });

  it("S11 429 🔴 — the budget belongs to the ACCOUNT, not to the address", async () => {
    const author = await asUser(app);
    const reporter = await asUser(app);
    const { entry } = await ugcEntry();

    // Twenty-one different posts, one reporter — the one-per-reporter rule is
    // not what refuses here. Written this way because the first attempt sent
    // twenty-one reports from twenty-one accounts on ONE address and was never
    // limited: an authenticated route keys its bucket by the verified actor, so
    // an office or a campus does not share a report budget. That is the right
    // behaviour and it is invisible unless the scenario is built to see it.
    let limited = false;
    for (let n = 0; n < 21 && !limited; n += 1) {
      const post = await seedPost(entry.id, { userId: author.id, bodySource: `p${n}` });
      const res = await report(post.id, { reason: `r${n}` }, reporter.cookie, "198.51.100.62");
      if (res.statusCode === 429) {
        expectError(res, 429);
        limited = true;
      }
    }
    expect(limited, "twenty in ten minutes, and the twenty-first is refused").toBe(true);
  });
});

describe("POST /ugc/{id}/report — F-221: the organisation's own report threshold counts", () => {
  it("🔴 F-221: a post of an organisation that set its threshold to 2 is held by the second report, one that did not by the third", async () => {
    const strict = await prisma.organization.create({
      data: { key: `strict-${unique()}`, name: "Strict" },
    });
    const plain = await prisma.organization.create({
      data: { key: `plain-${unique()}`, name: "Plain" },
    });
    // The instance's row is what an organisation's override sits on.
    await prisma.setting.create({
      data: {
        key: "ugc_report_threshold",
        group: "ugc",
        label: "Reports before a hold",
        type: "NUMBER",
        value: 3,
      },
    });
    await prisma.organizationSetting.create({
      data: { organizationId: strict.id, key: "ugc_report_threshold", value: 2 },
    });
    const a = await ugcEntry();
    const b = await ugcEntry();
    const author = await asUser(app);
    const strictPost = await seedPost(a.entry.id, {
      userId: author.id,
      organizationId: strict.id,
    });
    const plainPost = await seedPost(b.entry.id, {
      userId: author.id,
      organizationId: plain.id,
    });

    for (let n = 0; n < 2; n += 1) {
      const reporter = await asUser(app);
      await report(strictPost.id, { reason: "x" }, reporter.cookie);
      await report(plainPost.id, { reason: "x" }, reporter.cookie);
    }
    expect(
      (await prisma.ugcPost.findUniqueOrThrow({ where: { id: strictPost.id } })).status,
      "its own threshold is two",
    ).toBe("PENDING");
    expect(
      (await prisma.ugcPost.findUniqueOrThrow({ where: { id: plainPost.id } })).status,
      "another organisation's setting does not reach it: the instance's three applies",
    ).toBe("APPROVED");
  });
});
