import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { solvePow } = await import("../../src/lib/security/pow.js");

async function setSetting(key: string, value: unknown, type: "TEXT" | "NUMBER") {
  await prisma.setting.create({
    data: { key, group: "ugc", label: key, type, value: value as never },
  });
}

const AUTO_COMMENTS = {
  enabled: true,
  moderation: "auto",
  fields: { name: "off", email: "off", text: "required" },
};

describe("ugc anti-abuse (T24.4)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  async function user() {
    const u = await prisma.user.create({
      data: { email: `u-${Math.random().toString(36).slice(2)}@x.com`, role: "CUSTOMER" },
    });
    return { id: u.id, cookie: `access_token=${app.jwt.sign({ userId: u.id })}` };
  }

  async function ugcEntry(config: Prisma.InputJsonObject = AUTO_COMMENTS) {
    const type = await prisma.contentType.create({
      data: {
        key: `p-${Math.random().toString(36).slice(2)}`,
        name: "P",
        kind: "COLLECTION",
        config: { ugc: config },
      },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Bag",
        slug: `s-${Math.random().toString(36).slice(2)}`,
        status: "PUBLISHED",
        data: {},
      },
    });
    return { type, entry };
  }

  async function approvedPost(entryId: string, ownerId: string) {
    return prisma.ugcPost.create({
      data: {
        kind: "COMMENT",
        entryId,
        userId: ownerId,
        bodySource: "hi",
        bodyHtml: "<p>hi</p>",
        status: "APPROVED",
      },
    });
  }

  it("a banned word lands the post in SPAM, and the author sees what a clean post gets", async () => {
    await setSetting("ugc_banned_words", "viagra,casino", "TEXT");
    const { type, entry } = await ugcEntry();
    const author = await user();
    const comment = (bodySource: string, remoteAddress: string) =>
      app.inject({
        method: "POST",
        url: `/content/${type.key}/${entry.slug}/comments`,
        headers: { cookie: author.cookie },
        remoteAddress,
        payload: { bodySource },
      });
    const spam = await comment("cheap VIAGRA here", "10.1.1.1");
    const clean = await comment("a perfectly ordinary remark", "10.1.1.2");
    expect([spam.statusCode, clean.statusCode]).toEqual([201, 201]);

    // Masked — no oracle. The mask is the status a CLEAN post has under this
    // type's moderation (#1104), so it is asserted as a comparison: this used to
    // read "PENDING" whatever the moderation, which under `auto` — this type's —
    // is the one answer a clean post never gets.
    expect(spam.json().status).toBe(clean.json().status);
    expect(spam.json().status).toBe("APPROVED");
    const row = await prisma.ugcPost.findUnique({ where: { id: spam.json().id } });
    expect(row?.status).toBe("SPAM"); // real state hidden from the author
  });

  /**
   * AC3/AC4 (#901). The mask reports a `SPAM` post to its author as the status a
   * clean post would have had, so a spammer gets no signal — and the edit
   * refusal used to defeat it from one step away: it 409'd on the REAL status,
   * so an author shown "pending" who tried to edit was told the post "can no
   * longer be edited", which happens only to a post that is not pending.
   *
   * 🔴 The assertion is a COMPARISON of two responses, not a string checked
   * against one. An oracle is a DIFFERENCE, and a test that inspects a single
   * response cannot see one: every "expect the spam edit to be 200" passes just
   * as well when the pending edit is 403, and the oracle is still there.
   *
   * 🔴 Run under BOTH moderation settings, because the naive repair passes one
   * and inverts the other. Under `manual` a clean post is PENDING, so masking
   * SPAM to PENDING makes both editable. Under `auto` a clean post is APPROVED
   * and not editable — so that same mask would have made the spam post the only
   * one its author could edit, which is the same oracle read backwards.
   */
  async function editedAsAuthor(moderation: "auto" | "manual", sharedCode: number) {
    await setSetting("ugc_banned_words", "viagra,casino", "TEXT");
    const { type, entry } = await ugcEntry({ ...AUTO_COMMENTS, moderation });
    const author = await user();

    const post = async (bodySource: string) => {
      const res = await app.inject({
        method: "POST",
        url: `/content/${type.key}/${entry.slug}/comments`,
        headers: { cookie: author.cookie },
        remoteAddress: "10.1.1.1",
        payload: { bodySource },
      });
      expect(res.statusCode).toBe(201);
      return res.json().id as string;
    };
    const cleanId = await post("a perfectly ordinary remark");
    const spamId = await post("cheap VIAGRA here");

    // The premise, asserted rather than assumed: the two posts really are in
    // different states, or the comparison below proves nothing at all.
    const stored = await prisma.ugcPost.findMany({
      where: { id: { in: [cleanId, spamId] } },
      select: { id: true, status: true },
    });
    expect(new Map(stored.map((r) => [r.id, r.status]))).toEqual(
      new Map([
        [cleanId, moderation === "auto" ? "APPROVED" : "PENDING"],
        [spamId, "SPAM"],
      ]),
    );

    const edit = async (id: string) =>
      app.inject({
        method: "PATCH",
        url: `/me/ugc/${id}`,
        headers: { cookie: author.cookie },
        payload: { bodySource: "an edited remark" },
      });
    const clean = await edit(cleanId);
    const spam = await edit(spamId);

    // Pinned, so neither half can drift into agreeing for the wrong reason: two
    // identical 409s prove nothing when a 200 was expected, and vice versa.
    expect(clean.statusCode, `the control edit under ${moderation}`).toBe(sharedCode);
    expect(spam.statusCode).toBe(clean.statusCode);

    // Status, code and message — the whole body, with only the identifiers and
    // the timestamps that cannot match normalised away.
    const shape = (res: { json: () => Record<string, unknown> }) => {
      const body = { ...res.json() };
      for (const key of ["id", "createdAt", "updatedAt", "editedAt"]) delete body[key];
      return body;
    };
    expect(shape(spam), `indistinguishable under ${moderation}`).toEqual(shape(clean));

    return { cleanId, spamId };
  }

  it("🔒 a SPAM edit is indistinguishable from a PENDING one — manual (#901)", async () => {
    const { cleanId, spamId } = await editedAsAuthor("manual", 200);

    // The risk note: the moderator's view keeps showing the true state, and the
    // edit did not launder the post past moderation.
    const after = await prisma.ugcPost.findMany({
      where: { id: { in: [cleanId, spamId] } },
      select: { id: true, status: true, bodySource: true },
    });
    expect(after.find((r) => r.id === spamId)).toMatchObject({
      status: "SPAM",
      bodySource: "an edited remark",
    });
    expect(after.find((r) => r.id === cleanId)).toMatchObject({
      status: "PENDING",
      bodySource: "an edited remark",
    });
  });

  it("🔒 a SPAM edit is indistinguishable from an APPROVED one — auto (#901)", async () => {
    // Both refused, and that is the point: masking SPAM to a hard-coded PENDING
    // would refuse the clean post and ACCEPT the spam one.
    const { spamId } = await editedAsAuthor("auto", 409);
    const spam = await prisma.ugcPost.findUniqueOrThrow({ where: { id: spamId } });
    expect(spam).toMatchObject({ status: "SPAM", bodySource: "cheap VIAGRA here" });
  });

  it("reactions: like→dislike flips, value 0 clears, a guest can't react (401)", async () => {
    const { entry } = await ugcEntry();
    const author = await user();
    const voter = await user();
    const p = await approvedPost(entry.id, author.id);

    const like = await app.inject({
      method: "POST",
      url: `/ugc/${p.id}/react`,
      headers: { cookie: voter.cookie },
      payload: { value: 1 },
    });
    expect(like.json()).toMatchObject({ likeCount: 1, dislikeCount: 0, myReaction: 1 });

    const flip = await app.inject({
      method: "POST",
      url: `/ugc/${p.id}/react`,
      headers: { cookie: voter.cookie },
      payload: { value: -1 },
    });
    expect(flip.json()).toMatchObject({ likeCount: 0, dislikeCount: 1, myReaction: -1 });

    const clear = await app.inject({
      method: "POST",
      url: `/ugc/${p.id}/react`,
      headers: { cookie: voter.cookie },
      payload: { value: 0 },
    });
    expect(clear.json()).toMatchObject({ dislikeCount: 0, myReaction: 0 });

    const guest = await app.inject({
      method: "POST",
      url: `/ugc/${p.id}/react`,
      payload: { value: 1 },
    });
    expect(guest.statusCode).toBe(401);
  });

  it("reports: self→400, duplicate→409, and crossing the threshold auto-holds + alerts ops", async () => {
    await setSetting("ugc_report_threshold", 2, "NUMBER");
    const { entry } = await ugcEntry();
    const author = await user();
    const r1 = await user();
    const r2 = await user();
    const p = await approvedPost(entry.id, author.id);

    const self = await app.inject({
      method: "POST",
      url: `/ugc/${p.id}/report`,
      headers: { cookie: author.cookie },
      payload: { reason: "mine" },
    });
    expect(self.statusCode).toBe(400);

    const first = await app.inject({
      method: "POST",
      url: `/ugc/${p.id}/report`,
      headers: { cookie: r1.cookie },
      payload: { reason: "spam" },
    });
    expect(first.statusCode).toBe(201);
    const again = await app.inject({
      method: "POST",
      url: `/ugc/${p.id}/report`,
      headers: { cookie: r1.cookie },
      payload: { reason: "spam again" },
    });
    expect(again.statusCode).toBe(409);

    // Second distinct reporter crosses the threshold (2) → auto-hold + ops alert.
    const second = await app.inject({
      method: "POST",
      url: `/ugc/${p.id}/report`,
      headers: { cookie: r2.cookie },
      payload: { reason: "abuse" },
    });
    expect(second.statusCode).toBe(201);
    const held = await prisma.ugcPost.findUnique({ where: { id: p.id } });
    expect(held?.status).toBe("PENDING");
    expect(held?.reportCount).toBe(2);
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "ugc.reported.ops",
      expect.objectContaining({ postId: p.id }),
      expect.anything(),
    );
  });

  it("proof-of-work: when enabled, a post without a solution → 428 challenge, then solved → 201", async () => {
    await setSetting("ugc_pow_bits", 8, "NUMBER");
    const { type, entry } = await ugcEntry();
    const author = await user();
    const ip = "10.9.9.9";

    const challenged = await app.inject({
      method: "POST",
      url: `/content/${type.key}/${entry.slug}/comments`,
      headers: { cookie: author.cookie },
      remoteAddress: ip,
      payload: { bodySource: "let me in" },
    });
    expect(challenged.statusCode).toBe(428);
    const { powChallenge } = challenged.json();
    expect(powChallenge.prefix).toBeTruthy();

    const solution = solvePow(powChallenge.prefix, powChallenge.difficulty);
    const solved = await app.inject({
      method: "POST",
      url: `/content/${type.key}/${entry.slug}/comments`,
      headers: { cookie: author.cookie },
      remoteAddress: ip,
      payload: { bodySource: "let me in", powPrefix: powChallenge.prefix, powSolution: solution },
    });
    expect(solved.statusCode).toBe(201);
  });

  it("bursting past the per-route rate limit → 429", async () => {
    const { type, entry } = await ugcEntry();
    const author = await user();
    const ip = "10.7.7.7"; // one fixed source so the limiter accumulates
    let sawLimit = false;
    for (let i = 0; i < 12; i += 1) {
      const res = await app.inject({
        method: "POST",
        url: `/content/${type.key}/${entry.slug}/comments`,
        headers: { cookie: author.cookie },
        remoteAddress: ip,
        payload: { bodySource: `comment number ${i}` },
      });
      if (res.statusCode === 429) {
        sawLimit = true;
        break;
      }
    }
    expect(sawLimit).toBe(true);
  });
});
