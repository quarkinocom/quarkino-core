import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";
import { SYSTEM_VIEWER } from "../../src/services/authz/visibility.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  contentTranslationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { createContentType, attachField } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const { createEntryForAdmin, updateEntryForAdmin, publishEntryForAdmin } =
  await import("../../src/services/content/entry-admin.service.js");
const job = await import("../../src/services/content/translate-job.service.js");
const review = await import("../../src/services/content/translation-review.service.js");
const registry = await import("../../src/services/automation/providers/registry.js");
const config = await import("../../src/services/automation/provider-config.service.js");
const { setFeature } = await import("../../src/services/features/feature-flags.service.js");
const { bustLocaleConfig } = await import("../../src/services/i18n/locale-settings.js");
const { machineFieldsOf } = await import("../../src/services/content/machine-origin.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { EntryStatus } = await import("../../src/generated/prisma/enums.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Human review of machine translations, end to end (M61 T61.7, #453).
 *
 * The two 🔴 properties this file exists to hold: an unreviewed machine
 * translation neither publishes nor teaches the memory (AC 3) — and both
 * releases happen through ONE approval that also derives the T61.4 verdict
 * with the reviewer doing nothing extra (AC 2).
 */
describe("translation review", () => {
  let actorId: string;
  let reviewerId: string;
  let typeId: string;
  const access = { organizationId: ROOT_ORGANIZATION_ID, viewer: SYSTEM_VIEWER };
  const fake = { calls: 0 };

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    fake.calls = 0;

    registry.addTestTranslationProvider({
      key: "fake",
      label: "Fake",
      credentialFields: [],
      translate: (input) => {
        fake.calls += 1;
        return Promise.resolve({
          items: input.items.map((item) => ({ key: item.key, text: `fa:${item.text}` })),
          usage: { units: 10, unitKind: "characters" as const },
        });
      },
    });

    await setFeature("content_automation", true, { id: "system" });
    await prisma.setting.create({
      data: {
        key: "i18n_active_locales",
        group: "locales",
        label: "Active locales",
        type: "TEXT",
        value: JSON.stringify(["en", "fa"]),
      },
    });
    await bustLocaleConfig();
    await config.createProviderForAdmin({
      key: "fake",
      name: "Fake",
      providerKey: "fake",
      purpose: "translation",
      enabled: true,
      settings: { pricePerMillionMinor: 2_000_000 },
    });

    const actor = await prisma.user.create({ data: { email: "req@example.test", role: "ADMIN" } });
    actorId = actor.id;
    const reviewer = await prisma.user.create({
      data: { email: "rev@example.test", role: "ADMIN" },
    });
    reviewerId = reviewer.id;

    const type = await createContentType({ key: "piece", name: "Piece", kind: "COLLECTION" });
    typeId = type.id;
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
  });

  afterEach(() => {
    registry.removeTestTranslationProvider("fake");
  });
  afterAll(async () => resetDatabase());

  async function makeEntry(slug: string, data: Record<string, string>): Promise<string> {
    const entry = await createEntryForAdmin(
      { contentTypeId: typeId, title: slug, slug, data },
      actorId,
      rootAccess(),
    );
    return entry.id;
  }

  /** Translate one entry into fa and return the machine-written sister's id. */
  async function translated(entryId: string): Promise<string> {
    const made = await job.createTranslationJob(
      entryId,
      { targetLocales: ["fa"] },
      actorId,
      rootAccess(),
      rootAccess(),
    );
    await job.runTranslationJob(made.id);
    const group = (await prisma.entry.findUniqueOrThrow({ where: { id: entryId } }))
      .translationGroupId;
    const sister = await prisma.entry.findFirstOrThrow({
      where: { translationGroupId: group, locale: "fa" },
    });
    return sister.id;
  }

  /** AC 1 — the review state is the workflow's own, derived, not a new field. */
  it("derives the queue from machine-marked drafts, in the existing status vocabulary", async () => {
    // Structural: the enum this milestone was told not to grow has not grown.
    expect(Object.values(EntryStatus).sort()).toEqual(["ARCHIVED", "DRAFT", "PUBLISHED"]);

    const sisterId = await translated(await makeEntry("coat-1", { headline: "A wool coat" }));
    const sister = await prisma.entry.findUniqueOrThrow({ where: { id: sisterId } });
    expect(sister.status).toBe("DRAFT");

    const queue = await review.reviewQueue(access);
    expect(queue.total).toBe(1);
    expect(queue.entries[0]).toMatchObject({ id: sisterId, locale: "fa", machineFields: 1 });

    await review.approveTranslation(sisterId, reviewerId, access);
    // Approval empties the queue by clearing the rows it derives from.
    expect((await review.reviewQueue(access)).total).toBe(0);
  });

  /** AC 2 — approve derives the verdict on the paying call; nothing extra asked. */
  it("records accepted on an untouched approval and edited after a reviewer's correction", async () => {
    const untouched = await translated(
      await makeEntry("coat-2", { headline: "A wool coat", body: "Lined." }),
    );
    await review.approveTranslation(untouched, reviewerId, access);
    const acceptedRow = await prisma.modelUsage.findFirstOrThrow({
      where: { purpose: "translation", outcome: "OK" },
      orderBy: { createdAt: "desc" },
    });
    expect(acceptedRow.verdict).toBe("accepted");
    expect(acceptedRow.verdictSimilarity).toBe(100);

    const corrected = await translated(
      await makeEntry("coat-3", { headline: "A silk scarf", body: "Woven." }),
    );
    const entry = await prisma.entry.findUniqueOrThrow({ where: { id: corrected } });
    await updateEntryForAdmin(
      corrected,
      { data: { ...(entry.data as object), headline: "روسری ابریشمی" } },
      reviewerId,
      rootAccess({ organizationId: ROOT_ORGANIZATION_ID }),
      { humanEdit: true },
    );
    await review.approveTranslation(corrected, reviewerId, access);
    const editedRow = await prisma.modelUsage.findFirstOrThrow({
      where: { purpose: "translation", outcome: "OK" },
      orderBy: { createdAt: "desc" },
    });
    // One of the two bought answers was replaced: edited, and the originals
    // are gone by design, so no similarity figure — unmeasured, not made up.
    expect(editedRow.verdict).toBe("edited");
    expect(editedRow.verdictSimilarity).toBeNull();
  });

  it("records discarded on a rejection, and releases nothing", async () => {
    const sisterId = await translated(await makeEntry("coat-4", { headline: "A wool coat" }));
    await review.rejectTranslation(sisterId, reviewerId, access);
    const row = await prisma.modelUsage.findFirstOrThrow({
      where: { purpose: "translation", outcome: "OK" },
    });
    expect(row.verdict).toBe("discarded");
    expect(await machineFieldsOf(sisterId)).not.toHaveLength(0);
    await expect(publishEntryForAdmin(sisterId, rootAccess(), reviewerId)).rejects.toMatchObject({
      messageKey: "entry.needs_review",
    });
  });

  /** 🔴 AC 3 — unreviewed machine text does not publish; approval releases it. */
  it("refuses to publish an unreviewed machine translation, even for a named human", async () => {
    const sisterId = await translated(await makeEntry("coat-5", { headline: "A wool coat" }));
    await expect(publishEntryForAdmin(sisterId, rootAccess(), reviewerId)).rejects.toMatchObject({
      messageKey: "entry.needs_review",
    });
    await review.approveTranslation(sisterId, reviewerId, access);
    await publishEntryForAdmin(sisterId, rootAccess(), reviewerId);
    const sister = await prisma.entry.findUniqueOrThrow({ where: { id: sisterId } });
    expect(sister.status).toBe("PUBLISHED");
  });

  /** 🔴 AC 3 — unreviewed machine text does not teach the memory; approval does. */
  it("keeps unreviewed text out of the memory, and serves it after approval", async () => {
    const data = { headline: "A wool coat", body: "Lined and handmade." };
    const sisterA = await translated(await makeEntry("coat-6", data));

    // A second entry with the SAME source: the memory has learned nothing yet,
    // so the vendor is paid again (T61.1 AC 5, unreviewed direction).
    const callsBefore = fake.calls;
    await translated(await makeEntry("coat-7", data));
    expect(fake.calls).toBe(callsBefore + 1);

    // Approve the first sister: every surviving field becomes a review-approved
    // unit — including on paths the human-edit capture never stores.
    const { learned } = await review.approveTranslation(sisterA, reviewerId, access);
    expect(learned).toBe(2);
    const units = await prisma.translationUnit.findMany({ where: { approvedVia: "review" } });
    expect(units).toHaveLength(2);

    // A third entry with the same source: served, not bought.
    const callsAfterApprove = fake.calls;
    const sisterC = await translated(await makeEntry("coat-8", data));
    expect(fake.calls).toBe(callsAfterApprove);
    const sisterCData = (await prisma.entry.findUniqueOrThrow({ where: { id: sisterC } }))
      .data as Record<string, string>;
    expect(sisterCData.headline).toBe("fa:A wool coat");
    expect(
      await prisma.modelUsage.count({ where: { outcome: "MEMORY_HIT" } }),
    ).toBeGreaterThanOrEqual(1);
  });

  /** AC 4 — review off is a recorded setting, and only lowers T61.7's addition. */
  it("publishes with only the named-human floor when review is turned off", async () => {
    await prisma.setting.create({
      data: {
        key: "translation_review_required",
        group: "automation",
        label: "Require review",
        type: "BOOLEAN",
        value: false,
      },
    });
    const sisterId = await translated(await makeEntry("coat-9", { headline: "A wool coat" }));
    // D45.1's floor stands: nobody named, no publish.
    await expect(publishEntryForAdmin(sisterId, rootAccess())).rejects.toMatchObject({
      messageKey: "entry.machine_output_needs_human",
    });
    // A named human is enough again — exactly the pre-T61.7 bar.
    await publishEntryForAdmin(sisterId, rootAccess(), reviewerId);
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: sisterId } })).status).toBe(
      "PUBLISHED",
    );
  });

  /** AC 5 — the sheet shows source, machine output, and staleness; stores nothing. */
  it("shows the reviewer the source and the machine text, and flags a moved source", async () => {
    const sourceId = await makeEntry("coat-10", { headline: "A wool coat" });
    const sisterId = await translated(sourceId);

    const sheet = await review.reviewDetail(sisterId, access);
    expect(sheet.fields).toEqual([
      {
        fieldPath: "headline",
        sourceLocale: "en",
        sourceText: "A wool coat",
        machineText: "fa:A wool coat",
        providerKey: "fake",
        sourceChanged: false,
      },
    ]);

    // The source moves; the sheet says so rather than presenting a stale pair.
    const source = await prisma.entry.findUniqueOrThrow({ where: { id: sourceId } });
    await updateEntryForAdmin(
      sourceId,
      { data: { ...(source.data as object), headline: "A winter wool coat" } },
      actorId,
      rootAccess({ organizationId: ROOT_ORGANIZATION_ID }),
      { humanEdit: true },
    );
    const after = await review.reviewDetail(sisterId, access);
    expect(after.fields[0]).toMatchObject({
      sourceText: "A winter wool coat",
      sourceChanged: true,
    });

    // A stale pair is not a lesson: approval teaches only the matching field.
    const { learned } = await review.approveTranslation(sisterId, reviewerId, access);
    expect(learned).toBe(0);
  });
});
