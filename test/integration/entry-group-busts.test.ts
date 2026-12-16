import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeNotifyMock, makeQueueMocks } from "../helpers/queue-mocks.js";
import { composeFirstParty } from "../helpers/composition.js";

vi.mock("../../src/lib/queue/queues.js", () => makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => makeNotifyMock());
const busted = vi.hoisted(() => vi.fn(async (_entryId: string) => {}));
vi.mock("../../src/services/content/content-page.service.js", async (original) => ({
  ...(await original<typeof import("../../src/services/content/content-page.service.js")>()),
  bustContentPagesForEntry: busted,
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { pinEntry, unpinEntry, lapseExpiredPins, reorderPins } =
  await import("../../src/services/content/entry-pin.service.js");
const { linkAsSisters, unlinkTranslation } =
  await import("../../src/services/content/entry-translation.service.js");
const { normalizeEngagementConfig } =
  await import("../../src/models/content/content-relations.config.js");

await composeFirstParty();

/**
 * The entry writes that reach a whole translation group drop what was assembled
 * from each entry they touch (#1311).
 *
 * Every pin write drops what was assembled from each entry it wrote.
 * A pin is written across the translation group, so the page listing the
 * piece in another language is as stale as the one that was clicked; and a
 * reorder and a lapse moved entries in every list and dropped nothing.
 *
 * A page lists the languages its piece is published in, so linking two pieces
 * as translations, or taking one out of its group, changes the page of every
 * entry in the groups; both dropped nothing.
 */

const bustedIds = () => busted.mock.calls.map(([id]) => id).sort();

async function piece(typeId: string, slug: string) {
  const make = (locale: string, groupId?: string) =>
    prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: slug,
        slug,
        urlEncode: `${slug}-${locale}`,
        locale,
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
        ...(groupId ? { translationGroupId: groupId } : {}),
      },
    });
  const en = await make("en");
  const it = await make("it", en.translationGroupId);
  return { en, it, ids: [en.id, it.id].sort() };
}

let typeId: string;
let actorId: string;

beforeEach(async () => {
  await resetDatabase();
  const type = await prisma.contentType.create({
    data: {
      key: "news",
      name: "news",
      kind: "COLLECTION",
      config: { engagement: { ...normalizeEngagementConfig({ pinning: true }) } },
    },
  });
  typeId = type.id;
  actorId = (await prisma.user.create({ data: { email: "editor@example.test" } })).id;
  busted.mockClear();
});

describe("a pin write drops every entry it wrote", () => {
  it("a pin and an unpin: both languages of the piece", async () => {
    const one = await piece(typeId, "one");

    await pinEntry(one.en.id, actorId, rootAccess());
    expect(bustedIds()).toEqual(one.ids);

    busted.mockClear();
    await unpinEntry(one.en.id, actorId, rootAccess());
    expect(bustedIds()).toEqual(one.ids);
  });

  it("a reorder: every entry of every piece it moved", async () => {
    const one = await piece(typeId, "one");
    const two = await piece(typeId, "two");

    await reorderPins(
      [
        { entryId: one.en.id, order: 2 },
        { entryId: two.en.id, order: 1 },
      ],
      actorId,
    );

    expect(bustedIds()).toEqual([...one.ids, ...two.ids].sort());
  });

  it("a lapse: the entries whose pin fell due, and nothing when none did", async () => {
    const one = await piece(typeId, "one");
    const two = await piece(typeId, "two");
    const soon = new Date(Date.now() + 60_000);
    await pinEntry(one.en.id, actorId, rootAccess(), { until: soon });
    await pinEntry(two.en.id, actorId, rootAccess());
    busted.mockClear();

    expect(await lapseExpiredPins(new Date(soon.getTime() + 1))).toBe(2);
    expect(bustedIds()).toEqual(one.ids);

    busted.mockClear();
    expect(await lapseExpiredPins(new Date(soon.getTime() + 1))).toBe(0);
    expect(busted).not.toHaveBeenCalled();
  });
});

describe("a translation link drops every entry of the groups it changes", () => {
  const single = (slug: string, locale: string) =>
    prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: slug,
        slug,
        urlEncode: `${slug}-${locale}`,
        locale,
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
      },
    });

  it("linking: the entries of both groups", async () => {
    const one = await piece(typeId, "one");
    const german = await single("eins", "de");

    await linkAsSisters(one.en.id, german.id, actorId, rootAccess());

    expect(bustedIds()).toEqual([...one.ids, german.id].sort());
  });

  it("unlinking: the entry taken out, and the sisters it left", async () => {
    const one = await piece(typeId, "one");

    await unlinkTranslation(one.it.id, actorId, rootAccess());

    expect(bustedIds()).toEqual(one.ids);
    const group = (id: string) =>
      prisma.entry.findUniqueOrThrow({ where: { id } }).then((entry) => entry.translationGroupId);
    expect(await group(one.it.id)).not.toBe(await group(one.en.id));
  });
});
