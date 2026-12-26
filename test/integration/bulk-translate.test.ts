import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
const { createEntryForAdmin } = await import("../../src/services/content/entry-admin.service.js");
const job = await import("../../src/services/content/translate-job.service.js");
const bulk = await import("../../src/services/content/bulk-translate.service.js");
const registry = await import("../../src/services/automation/providers/registry.js");
const config = await import("../../src/services/automation/provider-config.service.js");
const { recordProviderFailure } =
  await import("../../src/services/automation/provider-health.service.js");
const { storeApprovedUnit } =
  await import("../../src/services/content/translation-memory.service.js");
const { glossaryRevisionOf } = await import("../../src/services/content/glossary.service.js");
const { setFeature } = await import("../../src/services/features/feature-flags.service.js");
const { bustLocaleConfig } = await import("../../src/services/i18n/locale-settings.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
import type { Viewer } from "../../src/services/authz/visibility.js";
import { composeFirstParty } from "../helpers/composition.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Bulk translation end to end (M61 T61.6, #454).
 *
 * The two properties everything here circles: the cost is SAID before it is
 * spent, on the job's own arithmetic (AC 2/AC 3) — and a repeat, a failure or
 * an outage never quietly buys anything (AC 4/AC 5/AC 7).
 */
describe("bulk translation", () => {
  let actorId: string;
  let typeId: string;
  let entryA: string;
  let entryB: string;
  const A_HEADLINE = "A wool coat";
  const A_BODY = "Lined and handmade.";
  const B_HEADLINE = "A silk scarf";
  const B_BODY = "Woven in Como.";
  let providerId: string;

  const fake = {
    calls: [] as string[][],
    failMarked: false,
  };

  const access = {
    organizationId: ROOT_ORGANIZATION_ID,
    // An operator who sees everything — visibility narrowing has its own tests.
    viewer: { kind: "admin", roleIds: [], capabilities: new Set(["instance:manage"]) } as Viewer,
    publish: rootAccess(),
  };

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    fake.calls = [];
    fake.failMarked = false;

    registry.addTestTranslationProvider({
      key: "fake",
      label: "Fake",
      credentialFields: [],
      translate: (input) => {
        fake.calls.push(input.items.map((item) => item.text));
        return Promise.resolve({
          items: input.items.map((item) =>
            fake.failMarked && item.text.includes("Como")
              ? { key: item.key, text: null, errorClass: "provider_error" as const }
              : { key: item.key, text: `fa:${item.text}` },
          ),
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
    providerId = (
      await config.createProviderForAdmin({
        key: "fake",
        name: "Fake",
        providerKey: "fake",
        purpose: "translation",
        enabled: true,
        settings: { pricePerMillionMinor: 2_000_000 },
      })
    ).id;

    const actor = await prisma.user.create({ data: { email: "op@example.test", role: "ADMIN" } });
    actorId = actor.id;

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
    entryA = await makeEntry("coat-1", { headline: A_HEADLINE, body: A_BODY });
    entryB = await makeEntry("scarf-1", { headline: B_HEADLINE, body: B_BODY });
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

  const request = () => ({ entryIds: [entryA, entryB], targetLocales: ["fa"] });

  /** Drain the run's queued children the way the worker would. */
  async function runChildren(runId: string): Promise<void> {
    const children = await prisma.translationJob.findMany({ where: { bulkRunId: runId } });
    for (const child of children) await job.runTranslationJob(child.id);
  }

  /** 🔴 AC 2 + AC 3 — the estimate counts what the job would count, memory split out. */
  it("prices the selection before anything is spent, with the memory's share apart", async () => {
    const chars = A_HEADLINE.length + A_BODY.length + B_HEADLINE.length + B_BODY.length;
    const before = await bulk.estimateBulkTranslation(request(), access);
    expect(before).toMatchObject({
      entries: 2,
      translatable: 2,
      skipped: [],
      targetLocales: ["fa"],
      units: chars,
      memoryUnits: 0,
      // chars × 2_000_000 / 1_000_000, ceiled — the job's own price arithmetic.
      estimatedCostMinor: Math.ceil(chars * 2),
      estimatedAvoidedCostMinor: 0,
      providerConfigured: true,
    });
    expect(fake.calls).toEqual([]); // an estimate never reaches a vendor

    // An editor has approved this headline before: the memory will serve it,
    // and the estimate must say so rather than pricing it as a buy (AC 3).
    await storeApprovedUnit({
      organizationId: ROOT_ORGANIZATION_ID,
      sourceLocale: "en",
      targetLocale: "fa",
      context: "piece:headline",
      sourceText: A_HEADLINE,
      targetText: "کت پشمی",
      approvedVia: "human_edit",
      glossaryRevision: await glossaryRevisionOf(ROOT_ORGANIZATION_ID),
    });
    const after = await bulk.estimateBulkTranslation(request(), access);
    expect(after.memoryUnits).toBe(A_HEADLINE.length);
    expect(after.units).toBe(chars - A_HEADLINE.length);
    expect(after.estimatedAvoidedCostMinor).toBe(Math.ceil(A_HEADLINE.length * 2));
  });

  /** AC 1 — one act: one run row, one ordinary job per entry, all through the queue. */
  it("starts one run over per-entry jobs and freezes the confirmed figures on it", async () => {
    const started = await bulk.startBulkTranslation(request(), actorId, access);
    expect(started.jobs).toBe(2);

    const run = await prisma.bulkTranslationRun.findUniqueOrThrow({ where: { id: started.id } });
    expect(run.estimatedUnits).toBe(started.estimate.units);
    expect(run.estimatedCostMinor).toBe(started.estimate.estimatedCostMinor);

    const children = await prisma.translationJob.findMany({ where: { bulkRunId: started.id } });
    expect(children).toHaveLength(2);
    expect(children.every((child) => child.status === "QUEUED")).toBe(true);
    expect(mockQueues.contentTranslationQueue.add).toHaveBeenCalledTimes(2);

    // The figures are FROZEN: the vendor's price changing does not rewrite
    // what the operator was told (AC 2's record half).
    await prisma.automationProvider.update({
      where: { id: providerId },
      data: { settings: { pricePerMillionMinor: 9_000_000 } },
    });
    const read = await bulk.readBulkTranslationRun(started.id, access);
    expect(read.estimatedCostMinor).toBe(started.estimate.estimatedCostMinor);
    expect(read.status).toBe("RUNNING");
    expect(read.counts).toEqual({ total: 2, completed: 0, partial: 0, failed: 0, pending: 2 });
  });

  /** AC 4 — one entry failing leaves the other's work standing, and the run says PARTIAL. */
  it("reports PARTIAL on a partial failure and rolls nothing back", async () => {
    fake.failMarked = true; // entry B's body fails at the vendor
    const started = await bulk.startBulkTranslation(request(), actorId, access);
    await runChildren(started.id);

    const read = await bulk.readBulkTranslationRun(started.id, access);
    expect(read.status).toBe("PARTIAL");
    expect(read.counts).toMatchObject({ total: 2, completed: 1, failed: 1, pending: 0 });

    // Entry A's Persian sister exists and keeps its text — not rolled back.
    const groupA = (await prisma.entry.findUniqueOrThrow({ where: { id: entryA } }))
      .translationGroupId;
    const sisterA = await prisma.entry.findFirst({
      where: { translationGroupId: groupA, locale: "fa" },
    });
    expect(sisterA).not.toBeNull();
    expect((sisterA!.data as { headline: string }).headline).toBe(`fa:${A_HEADLINE}`);
    // Entry B has no half-written sister — its job's all-or-none rule held.
    const groupB = (await prisma.entry.findUniqueOrThrow({ where: { id: entryB } }))
      .translationGroupId;
    expect(
      await prisma.entry.findFirst({ where: { translationGroupId: groupB, locale: "fa" } }),
    ).toBeNull();
  });

  /** AC 5 — the same request twice buys nothing the second time. */
  it("refuses a repeat outright, and skips the done entries when one is new", async () => {
    const started = await bulk.startBulkTranslation(request(), actorId, access);
    await runChildren(started.id);
    const callsAfterFirst = fake.calls.length;

    await expect(bulk.startBulkTranslation(request(), actorId, access)).rejects.toMatchObject({
      messageKey: "translation_bulk.nothing_to_do",
    });
    expect(fake.calls).toHaveLength(callsAfterFirst);
    expect(await prisma.bulkTranslationRun.count()).toBe(1);

    // One NEW entry beside the two done ones: only it gets a job, and the run
    // names the other two as already translated rather than silently thinner.
    const entryC = await makeEntry("belt-1", { headline: "A belt", body: "Plain." });
    const second = await bulk.startBulkTranslation(
      { entryIds: [entryA, entryB, entryC], targetLocales: ["fa"] },
      actorId,
      access,
    );
    expect(second.jobs).toBe(1);
    expect(second.estimate.skipped.map((s) => s.entryId).sort()).toEqual([entryA, entryB].sort());
    expect(second.estimate.skipped.every((s) => s.reason === "already_translated")).toBe(true);
  });

  /** 🔒 AC 6 — the ceiling is the setting's, read at request time. */
  it("bounds the selection by the bulk_translate_max_entries setting", async () => {
    await prisma.setting.create({
      data: {
        key: "bulk_translate_max_entries",
        group: "automation",
        label: "Bulk translate ceiling",
        type: "NUMBER",
        value: 2,
      },
    });
    const entryC = await makeEntry("belt-2", { headline: "A belt", body: "Plain." });
    await expect(
      bulk.estimateBulkTranslation(
        { entryIds: [entryA, entryB, entryC], targetLocales: ["fa"] },
        access,
      ),
    ).rejects.toMatchObject({ messageKey: "translation_bulk.too_many" });
    // Two is within it — the ceiling refuses the third, not the feature.
    const fine = await bulk.estimateBulkTranslation(request(), access);
    expect(fine.translatable).toBe(2);
  });

  /** 🔴 AC 7 — an open breaker is one refusal, not sixty queued failures. */
  it("refuses to start when every provider's breaker is open, writing nothing", async () => {
    // Five consecutive unavailable-classed failures — the breaker's own default.
    for (let i = 0; i < 5; i += 1) {
      await recordProviderFailure({ id: providerId, key: "fake" }, "transient");
    }

    await expect(bulk.startBulkTranslation(request(), actorId, access)).rejects.toMatchObject({
      messageKey: "translation_bulk.providers_unavailable",
    });
    expect(await prisma.bulkTranslationRun.count()).toBe(0);
    expect(await prisma.translationJob.count()).toBe(0);
    expect(mockQueues.contentTranslationQueue.add).not.toHaveBeenCalled();
    expect(fake.calls).toEqual([]);

    // The estimate still answers — pricing the work needs no provider to be up.
    const estimate = await bulk.estimateBulkTranslation(request(), access);
    expect(estimate.translatable).toBe(2);
  });
});
