import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  contentTranslationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const notifyMock = vi.hoisted(() => ({ notify: vi.fn(async () => undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess, rootReach } = await import("../helpers/access.js");
const { createContentType, attachField } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const admin = await import("../../src/services/content/entry-admin.service.js");
const coverage = await import("../../src/services/content/entry-coverage.service.js");
const job = await import("../../src/services/content/translate-job.service.js");
const registry = await import("../../src/services/automation/providers/registry.js");
const config = await import("../../src/services/automation/provider-config.service.js");
const { setFeature } = await import("../../src/services/features/feature-flags.service.js");
const { createTranslation } =
  await import("../../src/services/content/entry-translation.service.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Coverage in three states, and what staleness is allowed to act on
 * (M45 T45.2e).
 *
 * A translation is correct until the source changes, and **coverage that counts
 * a stale sister as covered is worse than no coverage** — it is a green number
 * saying a page is finished when it is not. AC4 is the one that matters to a
 * translator: a sister a PERSON wrote is never called stale and is never
 * re-sent, because overwriting somebody's work because a comma changed in the
 * source is the failure that gets a feature switched off.
 */
describe("entry translation coverage", () => {
  let sourceId: string;
  let authorId: string;
  const sent: string[][] = [];

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    sent.length = 0;

    registry.addTestTranslationProvider({
      key: "fake",
      label: "Fake",
      credentialFields: [],
      translate: (input) => {
        sent.push(input.items.map((item) => item.key));
        return Promise.resolve({
          items: input.items.map((item) => ({
            key: item.key,
            text: `${input.targetLocale}:${item.text}`,
          })),
          usage: { units: 10, unitKind: "characters" as const },
        });
      },
    });
    await setFeature("content_automation", true, { id: "system" });
    await config.createProviderForAdmin({
      key: "fake",
      name: "Fake",
      providerKey: "fake",
      purpose: "translation",
      enabled: true,
    });

    const author = await prisma.user.create({ data: { email: "ed@example.test", role: "ADMIN" } });
    authorId = author.id;
    const type = await createContentType({ key: "piece", name: "Piece", kind: "COLLECTION" });
    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    const body = await createContentField({ key: "body", label: "Body", type: "TEXTAREA" });
    for (const [index, field] of [headline, body].entries()) {
      await attachField(type.id, {
        fieldId: field.id,
        sortOrder: index,
        required: false,
        labelOverride: null,
        group: null,
      });
    }
    sourceId = (
      await admin.createEntryForAdmin(
        {
          contentTypeId: type.id,
          title: "Coat",
          slug: "coat",
          data: { headline: "A coat", body: "Wool, lined." },
        },
        authorId,
        rootAccess(),
      )
    ).id;
  });

  afterEach(() => registry.removeTestTranslationProvider("fake"));
  afterAll(async () => resetDatabase());

  async function translate(input: Parameters<typeof job.createTranslationJob>[1] = {}) {
    const created = await job.createTranslationJob(
      sourceId,
      { targetLocales: ["fa"], ...input },
      authorId,
      rootAccess(),
      rootAccess(),
    );
    return job.runTranslationJob(created.id);
  }

  const fa = async () => {
    const report = await coverage.getEntryCoverage(sourceId, rootAccess());
    return report.locales.find((row) => row.locale === "fa")!;
  };

  /** AC2 — three states, counted separately. */
  it("reports missing, then covered, then stale", async () => {
    expect((await coverage.getEntryCoverage(sourceId, rootAccess())).missing).toBe(1);
    expect((await fa()).state).toBe("missing");

    await translate();
    let report = await coverage.getEntryCoverage(sourceId, rootAccess());
    expect([report.covered, report.stale, report.missing]).toEqual([1, 0, 0]);

    /** AC1 — the source edited after the sister was made. */
    await admin.updateEntryForAdmin(
      sourceId,
      { data: { headline: "A long coat" } },
      authorId,
      rootAccess(),
    );
    report = await coverage.getEntryCoverage(sourceId, rootAccess());
    expect([report.covered, report.stale, report.missing]).toEqual([0, 1, 0]);
    expect((await fa()).state).toBe("stale");
  });

  /** AC5 — brought up to date, no longer stale. */
  it("stops calling a sister stale once it has been re-translated", async () => {
    await translate();
    await admin.updateEntryForAdmin(
      sourceId,
      { data: { headline: "A long coat" } },
      authorId,
      rootAccess(),
    );
    expect((await fa()).state).toBe("stale");

    await translate({ force: true });
    expect((await fa()).state).toBe("covered");
  });

  /** AC3 — only the stale fields are re-sent, asserted on the outgoing payload. */
  it("re-sends only the stale fields, so an unchanged one is not paid for twice", async () => {
    await translate();
    expect(sent[0]!.sort()).toEqual(["body", "headline"]);

    // Only `headline` moves.
    const current = await prisma.entry.findUniqueOrThrow({ where: { id: sourceId } });
    await admin.updateEntryForAdmin(
      sourceId,
      { data: { ...(current.data as Record<string, unknown>), headline: "A long coat" } },
      authorId,
      rootAccess(),
    );

    sent.length = 0;
    await translate({ staleOnly: true, force: true });
    // The whole point: `body` is not in the payload at all.
    expect(sent[0]).toEqual(["headline"]);
  });

  it("refuses a stale-only run when nothing is stale, rather than sending everything", async () => {
    await translate();
    await expect(
      job.createTranslationJob(
        sourceId,
        { targetLocales: ["fa"], staleOnly: true, force: true },
        authorId,
        rootAccess(),
        rootAccess(),
      ),
    ).rejects.toMatchObject({ messageKey: "translation_job.nothing_stale" });
  });

  /** AC4 — the one that matters to a translator. */
  it("never calls a human-authored sister stale, and never re-sends it", async () => {
    // A sister a person wrote: created and then typed, with no machine anywhere.
    const sister = await createTranslation(sourceId, { locale: "fa" }, authorId, rootAccess());
    await admin.updateEntryForAdmin(
      sister.id,
      { data: { headline: "یک پالتو", body: "پشمی" } },
      authorId,
      rootAccess(),
    );
    await admin.updateEntryForAdmin(
      sourceId,
      { data: { headline: "A long coat" } },
      authorId,
      rootAccess(),
    );

    const row = await fa();
    expect(row.humanAuthored).toBe(true);
    // Flagged for review — a flag, not a state, and nothing acts on it.
    expect(row.state).toBe("covered");
    expect(row.reviewNeeded).toBe(true);
    expect(row.staleFields).toEqual([]);

    // And a stale-only run finds nothing to do, rather than overwriting them.
    await expect(
      job.createTranslationJob(
        sourceId,
        { targetLocales: ["fa"], staleOnly: true, force: true },
        authorId,
        rootAccess(),
        rootAccess(),
      ),
    ).rejects.toMatchObject({ messageKey: "translation_job.nothing_stale" });
    expect(
      (
        (await prisma.entry.findUniqueOrThrow({ where: { id: sister.id } })).data as {
          headline: string;
        }
      ).headline,
    ).toBe("یک پالتو");
  });

  it("does not flag a human sister for review while the source has not moved", async () => {
    const sister = await createTranslation(sourceId, { locale: "fa" }, authorId, rootAccess());
    await admin.updateEntryForAdmin(
      sister.id,
      { data: { headline: "یک پالتو" } },
      authorId,
      rootAccess(),
    );
    expect((await fa()).reviewNeeded).toBe(false);
  });

  /** D45.3 AC9 — answerable from the entry payload, without a second request. */
  it("answers 'which fields still need a human' from the entry payload itself", async () => {
    await translate();
    const sisterId = (await fa()).entryId!;
    const dto = await admin.getEntryForAdmin(sisterId, rootAccess(rootReach()));
    expect(dto.machineFields.map((f) => f.fieldPath).sort()).toEqual(["body", "headline"]);
  });

  /** The digest — one message, not one per edit. */
  it("sends one stale digest per day rather than one per edit", async () => {
    await translate();
    await admin.updateEntryForAdmin(
      sourceId,
      { data: { headline: "One" } },
      authorId,
      rootAccess(),
    );
    await admin.updateEntryForAdmin(
      sourceId,
      { data: { headline: "Two" } },
      authorId,
      rootAccess(),
    );
    await admin.updateEntryForAdmin(
      sourceId,
      { data: { headline: "Three" } },
      authorId,
      rootAccess(),
    );

    notifyMock.notify.mockClear();
    expect(await coverage.notifyStaleTranslations()).toBe(1);
    expect(await coverage.notifyStaleTranslations()).toBe(1);

    type NotifyCall = [string, Record<string, string>, { dedupeKey?: string }?];
    const keys = (notifyMock.notify.mock.calls as unknown as NotifyCall[])
      .filter((call) => call[0] === "automation.sisters_stale")
      .map((call) => call[2]?.dedupeKey);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });

  it("sends no digest when nothing is stale", async () => {
    await translate();
    notifyMock.notify.mockClear();
    expect(await coverage.notifyStaleTranslations()).toBe(0);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });
});
