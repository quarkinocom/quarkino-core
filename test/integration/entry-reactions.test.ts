import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { reactToEntry } from "../../src/services/content/entry-reaction.service.js";
import {
  clearEntryReaction,
  groupReactionTotals,
  setEntryReaction,
} from "../../src/repositories/ugc/ugc-reaction.repository.js";
import { resolveEngagement } from "../../src/services/content/engagement-read.service.js";
import { normalizeEngagementConfig } from "../../src/models/content/content-relations.config.js";

/**
 * M44 T44.2 — reactions generalised to any entry, and gated per content type.
 *
 * Scenarios (S1..S12):
 *   S1  a reaction is stored against the entry and the cached totals follow
 *   S2  reacting twice replaces rather than duplicates — uniqueness holds
 *   S3  clearing removes the row and the totals follow
 *   S4  concurrent reactions do not lose a count
 *   S5  concurrent removals do not leave the aggregate wrong
 *   S6  a post reaction and an entry reaction coexist, and neither constrains the other
 *   S7  a row targeting neither, or both, is refused by the database
 *   S8  reactions disabled on the type ⇒ 404, not 403
 *   S9  a negative value on a type that does not offer one is a keyed 400
 *   S10 a negative value IS accepted where the type offers it
 *   S11 counts aggregate across sister locales, per T44.1c's rule
 *   S12 the caller's own reaction is present when signed in and null otherwise
 */

async function makeType(key: string, engagement?: Record<string, boolean>) {
  return prisma.contentType.create({
    data: {
      key,
      name: key,
      kind: "COLLECTION",
      ...(engagement
        ? { config: { engagement: { ...normalizeEngagementConfig(engagement) } } }
        : {}),
    },
  });
}

async function makeEntry(typeId: string, slug: string, locale = "en", groupId?: string) {
  return prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title: slug,
      slug,
      urlEncode: `${slug}-${locale}`,
      locale,
      status: "PUBLISHED",
      data: {},
      ...(groupId ? { translationGroupId: groupId } : {}),
    },
  });
}

async function makeUser(email: string) {
  return prisma.user.create({ data: { email } });
}

beforeEach(async () => {
  await resetDatabase();
});

describe("T44.2a — the generalised reaction", () => {
  it("S1/S2 — stores one row per person per entry and keeps the totals in step", async () => {
    const type = await makeType("article");
    const entry = await makeEntry(type.id, "s1");
    const user = await makeUser("a@example.com");

    let totals = await setEntryReaction(entry.id, user.id, 1);
    expect(totals).toEqual({ likeCount: 1, dislikeCount: 0 });

    // The same person again: a replacement, not a second row.
    totals = await setEntryReaction(entry.id, user.id, -1);
    expect(totals).toEqual({ likeCount: 0, dislikeCount: 1 });
    expect(await prisma.ugcReaction.count({ where: { entryId: entry.id } })).toBe(1);
  });

  it("S3 — clearing removes the row and the totals follow", async () => {
    const type = await makeType("article");
    const entry = await makeEntry(type.id, "s3");
    const user = await makeUser("b@example.com");

    await setEntryReaction(entry.id, user.id, 1);
    const totals = await clearEntryReaction(entry.id, user.id);
    expect(totals).toEqual({ likeCount: 0, dislikeCount: 0 });
    expect(await prisma.ugcReaction.count({ where: { entryId: entry.id } })).toBe(0);
  });

  it("S4 — twelve concurrent reactions lose no count", async () => {
    const type = await makeType("article");
    const entry = await makeEntry(type.id, "s4");
    const users = await Promise.all(
      Array.from({ length: 12 }, (_, i) => makeUser(`c${i}@example.com`)),
    );

    await Promise.all(users.map((u) => setEntryReaction(entry.id, u.id, 1)));

    const reread = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(reread.likeCount).toBe(12);
    expect(await prisma.ugcReaction.count({ where: { entryId: entry.id } })).toBe(12);
  });

  it("S5 — concurrent removals leave the aggregate exactly right", async () => {
    const type = await makeType("article");
    const entry = await makeEntry(type.id, "s5");
    const users = await Promise.all(
      Array.from({ length: 10 }, (_, i) => makeUser(`d${i}@example.com`)),
    );
    for (const u of users) await setEntryReaction(entry.id, u.id, 1);

    // Six of the ten withdraw at once. A cached count nudged by a delta in
    // application code lands anywhere between 4 and 9 here.
    await Promise.all(users.slice(0, 6).map((u) => clearEntryReaction(entry.id, u.id)));

    const reread = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(reread.likeCount).toBe(4);
  });

  it("S6 — a post reaction and an entry reaction coexist and do not constrain each other", async () => {
    const type = await makeType("article");
    const entry = await makeEntry(type.id, "s6");
    const user = await makeUser("e@example.com");
    const post = await prisma.ugcPost.create({
      data: {
        kind: "COMMENT",
        entryId: entry.id,
        userId: user.id,
        bodySource: "hi",
        bodyHtml: "<p>hi</p>",
        status: "APPROVED",
      },
    });

    await prisma.ugcReaction.create({ data: { postId: post.id, userId: user.id, value: 1 } });
    await setEntryReaction(entry.id, user.id, -1);

    expect(await prisma.ugcReaction.count({ where: { userId: user.id } })).toBe(2);
    const reread = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    // The entry's totals count only the reactions ON the entry, never the ones
    // on the comments about it.
    expect(reread.dislikeCount).toBe(1);
    expect(reread.likeCount).toBe(0);
  });

  it("S7 — a reaction targeting neither, or both, is refused by the database", async () => {
    const type = await makeType("article");
    const entry = await makeEntry(type.id, "s7");
    const user = await makeUser("f@example.com");
    const post = await prisma.ugcPost.create({
      data: {
        kind: "COMMENT",
        entryId: entry.id,
        userId: user.id,
        bodySource: "hi",
        bodyHtml: "<p>hi</p>",
        status: "APPROVED",
      },
    });

    await expect(
      prisma.ugcReaction.create({ data: { userId: user.id, value: 1 } }),
    ).rejects.toThrow();
    await expect(
      prisma.ugcReaction.create({
        data: { userId: user.id, value: 1, postId: post.id, entryId: entry.id },
      }),
    ).rejects.toThrow();
  });

  it("S11 — reaction counts aggregate across sister locales, per T44.1c's rule", async () => {
    const type = await makeType("article");
    const en = await makeEntry(type.id, "s11", "en");
    const it = await makeEntry(type.id, "s11", "it", en.translationGroupId);
    const a = await makeUser("g@example.com");
    const b = await makeUser("h@example.com");
    await setEntryReaction(en.id, a.id, 1);
    await setEntryReaction(it.id, b.id, 1);

    const totals = await groupReactionTotals([
      { translationGroupId: en.translationGroupId, organizationId: en.organizationId },
    ]);
    expect(totals.get(en.translationGroupId)).toEqual({ likeCount: 2, dislikeCount: 0 });

    const resolved = await resolveEngagement(
      [
        {
          id: en.id,
          translationGroupId: en.translationGroupId,
          organizationId: en.organizationId,
          viewCount: 0,
          likeCount: 1,
          dislikeCount: 0,
        },
      ],
      null,
    );
    expect(resolved.get(en.id)!.reactions.up).toEqual({ thisLocale: 1, translationGroup: 2 });
  });

  it("S12 — my own reaction is answered when signed in and null otherwise", async () => {
    const type = await makeType("article");
    const entry = await makeEntry(type.id, "s12");
    const user = await makeUser("i@example.com");
    await setEntryReaction(entry.id, user.id, -1);

    const subject = {
      id: entry.id,
      translationGroupId: entry.translationGroupId,
      organizationId: entry.organizationId,
      viewCount: 0,
      likeCount: 0,
      dislikeCount: 1,
    };

    const asGuest = await resolveEngagement([subject], null);
    // `null`, not `0`: "you have not reacted" and "we do not know who you are"
    // are different answers.
    expect(asGuest.get(entry.id)!.reactions.mine).toBeNull();

    const asUser = await resolveEngagement([subject], user.id);
    expect(asUser.get(entry.id)!.reactions.mine).toBe(-1);

    const other = await makeUser("j@example.com");
    const asOther = await resolveEngagement([subject], other.id);
    expect(asOther.get(entry.id)!.reactions.mine).toBe(0);
  });
});

describe("T44.2b — per-type configuration", () => {
  it("S8 — a type with reactions off answers 404, not 403", async () => {
    const type = await makeType("legal");
    await makeEntry(type.id, "terms");
    const user = await makeUser("k@example.com");

    await expect(
      reactToEntry({
        userId: user.id,
        typeKey: "legal",
        slug: "terms",
        locale: "en",
        value: 1,
        storefront: null,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it("S9 — a negative value is a keyed 400 where the type does not offer one", async () => {
    const type = await makeType("article", { reactions: true });
    await makeEntry(type.id, "piece");
    const user = await makeUser("l@example.com");

    await expect(
      reactToEntry({
        userId: user.id,
        typeKey: "article",
        slug: "piece",
        locale: "en",
        value: -1,
        storefront: null,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      messageKey: "content.negative_reaction_not_offered",
    });
    // And it is a refusal rather than a clamp: nothing was written.
    expect(await prisma.ugcReaction.count()).toBe(0);
  });

  it("S10 — the negative value is accepted where the type offers it (D44.4)", async () => {
    const type = await makeType("review-target", { reactions: true, negativeReactions: true });
    const entry = await makeEntry(type.id, "piece");
    const user = await makeUser("m@example.com");

    const result = await reactToEntry({
      userId: user.id,
      typeKey: "review-target",
      slug: "piece",
      locale: "en",
      value: -1,
      storefront: null,
    });
    expect(result).toEqual({ likeCount: 0, dislikeCount: 1, myReaction: -1 });
    const reread = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(reread.dislikeCount).toBe(1);
  });

  it("an unpublished entry is a 404 even where the type accepts reactions", async () => {
    const type = await makeType("article", { reactions: true });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "draft",
        slug: "draft",
        urlEncode: "draft-en",
        locale: "en",
        status: "DRAFT",
        data: {},
      },
    });
    const user = await makeUser("n@example.com");

    await expect(
      reactToEntry({
        userId: user.id,
        typeKey: "article",
        slug: "draft",
        locale: "en",
        value: 1,
        storefront: null,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it("refuses a negative-value config on a type that takes no reactions at all", () => {
    expect(() => normalizeEngagementConfig({ negativeReactions: true })).toThrow();
    expect(() => normalizeEngagementConfig({ reactions: "yes" })).toThrow();
    expect(normalizeEngagementConfig({})).toEqual({
      reactions: false,
      negativeReactions: false,
      favourites: false,
      pinning: false,
    });
  });
});
