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
const { rootAccess, rootReach } = await import("../helpers/access.js");
const { createContentType, attachField } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const admin = await import("../../src/services/content/entry-admin.service.js");
const origin = await import("../../src/services/content/machine-origin.service.js");
const job = await import("../../src/services/content/translate-job.service.js");
const registry = await import("../../src/services/automation/providers/registry.js");
const config = await import("../../src/services/automation/provider-config.service.js");
const { setFeature } = await import("../../src/services/features/feature-flags.service.js");
const { runDueContentSchedules } =
  await import("../../src/services/content/content-schedule.service.js");
const { duplicateEntry } = await import("../../src/services/content/entry-duplicate.service.js");
const { approveTranslation } =
  await import("../../src/services/content/translation-review.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Machine output is marked per FIELD, traceable to what it was made from, and
 * cannot publish itself (M45 T45.2d, D45.1, D45.3).
 *
 * The two decisions this file exists to hold to their word:
 *
 *   - **Per field.** Per entry, one human-corrected sentence marks a whole page
 *     as reviewed while every other field is still machine output — which makes
 *     the marker mean nothing exactly when somebody starts trusting it.
 *   - **Never publishes itself.** Not a default and not a setting: a setting
 *     that exists is eventually on, so the guard is a service-level refusal
 *     asserted by ATTEMPTING the publication, not by observing that nothing
 *     does it.
 */
describe("machine-written fields and the human-publish rule", () => {
  let sourceId: string;
  let authorId: string;
  let typeId: string;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();

    registry.addTestTranslationProvider({
      key: "fake",
      label: "Fake",
      credentialFields: [],
      translate: (input) =>
        Promise.resolve({
          items: input.items.map((item) => ({
            key: item.key,
            text: `${input.targetLocale}:${item.text}`,
          })),
          usage: { units: 10, unitKind: "characters" as const },
        }),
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

  async function translate() {
    const created = await job.createTranslationJob(
      sourceId,
      { targetLocales: ["fa"] },
      authorId,
      rootAccess(),
      rootAccess(),
    );
    await job.runTranslationJob(created.id);
    return prisma.entry.findFirstOrThrow({ where: { locale: "fa", contentTypeId: typeId } });
  }

  /** AC2 — the source locale and the source REVISION are both recorded. */
  it("records what each field was made from, including which revision", async () => {
    const sister = await translate();
    const fields = await origin.machineFieldsOf(sister.id);

    expect(fields.map((f) => f.fieldPath).sort()).toEqual(["body", "headline"]);
    for (const field of fields) {
      expect(field.sourceLocale).toBe("en");
      expect(field.providerKey).toBe("fake");
      // Recording only the locale would make staleness undetectable, which is
      // the whole reason the revision is here.
      expect(field.sourceRevision).toBeGreaterThan(0);
    }
  });

  /** AC1 — attempted, not observed. */
  it("refuses to publish machine output with nobody behind the publication", async () => {
    const sister = await translate();

    await expect(admin.publishEntryForAdmin(sister.id, rootAccess())).rejects.toMatchObject({
      messageKey: "entry.machine_output_needs_human",
    });
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: sister.id } })).status).toBe(
      "DRAFT",
    );
  });

  it("refuses a SCHEDULED publish of machine output, because a schedule is not a person", async () => {
    const sister = await translate();
    await prisma.entry.update({
      where: { id: sister.id },
      data: { scheduledPublishAt: new Date(Date.now() - 60_000) },
    });

    const swept = await runDueContentSchedules(new Date());
    expect(swept.published).toBe(0);
    expect(swept.skipped).toBe(1);
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: sister.id } })).status).toBe(
      "DRAFT",
    );
  });

  it("routes a NAMED person through review by default — approve, then publish", async () => {
    const sister = await translate();
    // Since M61 T61.7, pressing publish is no longer the review itself: with
    // `translation_review_required` at its default, a named person is routed
    // through the queue first. The world where their name alone sufficed —
    // D45.1 exactly as it first shipped — is the setting-off path, pinned in
    // test/integration/translation-review.test.ts (AC 4).
    await expect(
      admin.publishEntryForAdmin(sister.id, rootAccess(), authorId),
    ).rejects.toMatchObject({
      messageKey: "entry.needs_review",
    });
    await approveTranslation(sister.id, authorId, {
      organizationId: ROOT_ORGANIZATION_ID,
      viewer: SYSTEM_VIEWER,
    });
    const published = await admin.publishEntryForAdmin(sister.id, rootAccess(), authorId);
    expect(published.status).toBe("PUBLISHED");
  });

  it("leaves an ordinary entry publishable by a schedule, as it always was", async () => {
    await prisma.entry.update({
      where: { id: sourceId },
      data: { scheduledPublishAt: new Date(Date.now() - 60_000) },
    });
    const swept = await runDueContentSchedules(new Date());
    expect(swept.published).toBe(1);
  });

  /** AC3 / D45.3 AC8 — only the field a person touched loses its marker. */
  it("clears the marker on the field a person edited and leaves the rest marked", async () => {
    const sister = await translate();
    const before = await prisma.entry.findUniqueOrThrow({ where: { id: sister.id } });

    await admin.updateEntryForAdmin(
      sister.id,
      { data: { ...(before.data as Record<string, unknown>), headline: "یک پالتو" } },
      authorId,
      rootAccess(),
    );

    const after = await origin.machineFieldsOf(sister.id);
    expect(after.map((f) => f.fieldPath)).toEqual(["body"]);
    // The entry-level answer is DERIVED, so it still says "a machine wrote
    // some of this" — which is the case the per-entry design gets wrong.
    expect(await origin.isMachineWritten(sister.id)).toBe(true);
  });

  it("stops saying a machine wrote it once a person has touched every marked field", async () => {
    const sister = await translate();

    await admin.updateEntryForAdmin(
      sister.id,
      { data: { headline: "یک پالتو", body: "پشمی" } },
      authorId,
      rootAccess(),
    );

    expect(await origin.machineFieldsOf(sister.id)).toEqual([]);
    expect(await origin.isMachineWritten(sister.id)).toBe(false);
    // And it can now be published by a schedule like any other entry.
    await expect(admin.publishEntryForAdmin(sister.id, rootAccess())).resolves.toBeDefined();
  });

  it("does not clear a marker when a save changed nothing about that field", async () => {
    const sister = await translate();
    const before = await prisma.entry.findUniqueOrThrow({ where: { id: sister.id } });

    await admin.updateEntryForAdmin(
      sister.id,
      { data: before.data as Record<string, unknown>, title: "Renamed" },
      authorId,
      rootAccess(),
    );
    expect((await origin.machineFieldsOf(sister.id)).map((f) => f.fieldPath).sort()).toEqual([
      "body",
      "headline",
    ]);
  });

  /** AC5 — readable through the API, on the payload itself. */
  it("serves the markers on the entry payload, with their staleness", async () => {
    const sister = await translate();
    const dto = await admin.getEntryForAdmin(sister.id, rootAccess(rootReach()));

    expect(dto.machineFields.map((f) => f.fieldPath).sort()).toEqual(["body", "headline"]);
    expect(dto.machineFields.every((f) => f.stale === false)).toBe(true);
    expect(dto.machineFields[0]!.sourceLocale).toBe("en");
  });

  it("reads a marker as stale only when THAT field's source changed", async () => {
    const sister = await translate();
    const source = await prisma.entry.findUniqueOrThrow({ where: { id: sourceId } });
    await admin.updateEntryForAdmin(
      sourceId,
      { data: { ...(source.data as Record<string, unknown>), headline: "A long coat" } },
      authorId,
      rootAccess(),
    );

    const dto = await admin.getEntryForAdmin(sister.id, rootAccess(rootReach()));
    // Per FIELD, not per entry: editing one sentence does not declare the whole
    // page stale, and a "re-translate the stale ones" run therefore re-sends
    // one field rather than paying for the entry again.
    expect(dto.machineFields.find((f) => f.fieldPath === "headline")?.stale).toBe(true);
    expect(dto.machineFields.find((f) => f.fieldPath === "body")?.stale).toBe(false);
  });

  it("carries the markers to a duplicate, so a copy cannot launder them away", async () => {
    const sister = await translate();
    const copy = (await duplicateEntry(sister.id, {}, authorId, rootAccess())).entries[0]!;

    expect((await origin.machineFieldsOf(copy.id)).map((f) => f.fieldPath).sort()).toEqual([
      "body",
      "headline",
    ]);
    await expect(admin.publishEntryForAdmin(copy.id, rootAccess())).rejects.toMatchObject({
      messageKey: "entry.machine_output_needs_human",
    });
  });

  it("leaves an entry nothing wrote for it with an empty marker list", async () => {
    const dto = await admin.getEntryForAdmin(sourceId, rootAccess(rootReach()));
    expect(dto.machineFields).toEqual([]);
  });
});
