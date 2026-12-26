import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";
import { giveSystemRole } from "../helpers/actors.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  contentTranslationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const notifySpy = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<typeof import("../../src/services/notifications/notify.js")>()),
  notify: notifySpy,
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { createContentType, attachField } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const { createEntryForAdmin } = await import("../../src/services/content/entry-admin.service.js");
const job = await import("../../src/services/content/translate-job.service.js");
const registry = await import("../../src/services/automation/providers/registry.js");
const config = await import("../../src/services/automation/provider-config.service.js");
const { setFeature } = await import("../../src/services/features/feature-flags.service.js");
const { bustLocaleConfig } = await import("../../src/services/i18n/locale-settings.js");
const { updateEntryForAdmin } = await import("../../src/services/content/entry-admin.service.js");
const { runDueContentSchedules } =
  await import("../../src/services/content/content-schedule.service.js");

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

describe("the translation job — what a run must not leave behind or buy twice (issue #14)", () => {
  let sourceId: string;
  let authorId: string;
  let typeId: string;

  /** A provider under the test's control. Registered per test, removed after. */
  const fake = {
    calls: [] as { targetLocale: string; keys: string[] }[],
    behaviour: "translate" as "translate" | "too-long",
    attempts: 0,
  };

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    fake.calls = [];
    fake.behaviour = "translate";
    fake.attempts = 0;

    registry.addTestTranslationProvider({
      key: "fake",
      label: "Fake",
      credentialFields: [],
      translate: (input) => {
        fake.attempts += 1;
        fake.calls.push({
          targetLocale: input.targetLocale,
          keys: input.items.map((item) => item.key),
        });
        return Promise.resolve({
          items: input.items.map((item, index) => {
            void index;
            // The headline is capped at 40 characters, so this is an answer the
            // validated write refuses AFTER the vendor has been paid.
            if (fake.behaviour === "too-long" && item.key === "headline") {
              return { key: item.key, text: "x".repeat(200) };
            }
            return { key: item.key, text: `${input.targetLocale}:${item.text}` };
          }),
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
    });

    const author = await prisma.user.create({ data: { email: "ed@example.test", role: "ADMIN" } });
    authorId = author.id;
    // Who asked is asked again when the job runs: may they take a page down (#258)?
    await giveSystemRole(author.id, "super_admin");
    const type = await createContentType({ key: "piece", name: "Piece", kind: "COLLECTION" });
    typeId = type.id;
    const headline = await createContentField({
      key: "headline",
      label: "Headline",
      type: "TEXT",
      maxLength: 40,
    });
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
      await createEntryForAdmin(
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

  const run = async (input: Parameters<typeof job.createTranslationJob>[1] = {}) => {
    const created = await job.createTranslationJob(
      sourceId,
      input,
      authorId,
      rootAccess(),
      rootAccess(),
    );
    return job.runTranslationJob(created.id);
  };

  const sister = () =>
    prisma.entry.findFirstOrThrow({ where: { id: { not: sourceId }, contentTypeId: typeId } });
  const editSource = (headline: string) =>
    updateEntryForAdmin(
      sourceId,
      { data: { headline, body: "Wool, lined." } },
      authorId,
      rootAccess(),
      { humanEdit: true },
    );

  it("🔴 F-225: staleOnly, with no force, rewrites the stale field of an existing sister", async () => {
    await run({ targetLocales: ["fa"] });
    await editSource("A new coat");

    const outcome = await run({ staleOnly: true });

    expect(outcome.status, JSON.stringify(outcome.results)).toBe("COMPLETED");
    expect((await sister()).data).toMatchObject({
      headline: "fa:A new coat",
      body: "fa:Wool, lined.",
    });
    // The job's own record says it was allowed to overwrite, and only what was stale.
    const record = await prisma.translationJob.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
    expect(record.force).toBe(true);
    expect(record.onlyFields).toEqual(["headline"]);
  });

  it("🔴 F-187: a machine rewrite of a PUBLISHED sister takes it back to a draft, where review finds it", async () => {
    await run({ targetLocales: ["fa"] });
    const first = await sister();
    await prisma.entry.update({
      where: { id: first.id },
      data: { status: "PUBLISHED", publishedAt: new Date() },
    });
    await prisma.entryFieldOrigin.deleteMany({ where: { entryId: first.id } });

    const outcome = await run({ targetLocales: ["fa"], force: true });

    expect(outcome.status).toBe("COMPLETED");
    const after = await sister();
    expect(after.status).toBe("DRAFT");
    expect(after.publishedAt).toBeNull();
    // The queue is "a draft with at least one machine field".
    expect(await prisma.entryFieldOrigin.count({ where: { entryId: after.id } })).toBeGreaterThan(
      0,
    );
  });

  it("🔴 #258: the machine's text is never on the live row, not for the length of one call", async () => {
    await run({ targetLocales: ["fa"] });
    const first = await sister();
    await prisma.entry.update({
      where: { id: first.id },
      data: { status: "PUBLISHED", publishedAt: new Date() },
    });
    await editSource("A new coat");
    // The database says what each statement left on the row, in the order they ran.
    await prisma.$executeRawUnsafe(
      `CREATE TABLE sister_states (n serial, status text, headline text)`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION note_sister() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN INSERT INTO sister_states (status, headline) VALUES (NEW.status::text, NEW.data ->> 'headline'); RETURN NULL; END $$`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER note_sister AFTER UPDATE ON entries FOR EACH ROW WHEN (NEW.id = '${first.id}') EXECUTE FUNCTION note_sister()`,
    );
    try {
      expect((await run({ targetLocales: ["fa"], force: true })).status).toBe("COMPLETED");
      const states = await prisma.$queryRawUnsafe<{ status: string; headline: string }[]>(
        `SELECT status, headline FROM sister_states ORDER BY n`,
      );
      expect(states.map((state) => state.headline)).toContain("fa:A new coat");
      expect(states).not.toContainEqual({ status: "PUBLISHED", headline: "fa:A new coat" });
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER note_sister ON entries`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION note_sister()`);
      await prisma.$executeRawUnsafe(`DROP TABLE sister_states`);
    }
  });

  it("🔒 #258: a page published after the job was asked for is left alone when the asker may not publish", async () => {
    await run({ targetLocales: ["fa"] });
    const first = await sister();
    const role = await prisma.role.create({
      data: {
        key: "translator",
        name: "Translator",
        capabilities: { create: { capability: "content:author" } },
      },
    });
    const translator = await prisma.user.create({
      data: {
        email: "translator@example.test",
        role: "ADMIN",
        roleAssignments: { create: { roleId: role.id } },
      },
    });
    const asked = await job.createTranslationJob(
      sourceId,
      { targetLocales: ["fa"], force: true },
      translator.id,
      rootAccess(),
      null,
    );
    await prisma.entry.update({
      where: { id: first.id },
      data: { status: "PUBLISHED", publishedAt: new Date() },
    });
    fake.attempts = 0;
    const outcome = await job.runTranslationJob(asked.id);
    expect(outcome.status).toBe("FAILED");
    expect(outcome.results).toEqual([
      { locale: "fa", path: "*", ok: false, errorClass: "published_needs_publish" },
    ]);
    expect(fake.attempts, "refused before the vendor is paid").toBe(0);
    expect((await sister()).status).toBe("PUBLISHED");
  });

  it("F-187: a sister that is already a draft stays one, and a new sister is a draft", async () => {
    await run({ targetLocales: ["fa"] });
    expect((await sister()).status).toBe("DRAFT");
    await run({ targetLocales: ["fa"], force: true });
    expect((await sister()).status).toBe("DRAFT");
  });

  it("🔴 F-188: a run that throws after the claim ends FAILED, not RUNNING for ever", async () => {
    fake.behaviour = "too-long";
    const created = await job.createTranslationJob(
      sourceId,
      { targetLocales: ["fa"] },
      authorId,
      rootAccess(),
      rootAccess(),
    );

    await expect(job.runTranslationJob(created.id)).rejects.toBeDefined();

    const record = await prisma.translationJob.findUniqueOrThrow({ where: { id: created.id } });
    expect(record.status).toBe("FAILED");
    expect(record.finishedAt).not.toBeNull();
    expect(record.results).toContainEqual(expect.objectContaining({ ok: false }));
    expect(notifySpy).toHaveBeenCalledWith(
      "automation.translation_failed",
      expect.objectContaining({ locales: "fa" }),
    );
  });

  it("🔴 F-188: a job that has been RUNNING for hours is failed by the sweep, and a young one is left", async () => {
    const mk = (status: string, ageMs: number) =>
      prisma.translationJob.create({
        data: {
          entryId: sourceId,
          sourceLocale: "en",
          targetLocales: ["fa"],
          status,
          startedAt: new Date(Date.now() - ageMs),
          createdAt: new Date(Date.now() - ageMs),
        },
      });
    const stale = await mk("RUNNING", 3 * 3_600_000);
    const young = await mk("RUNNING", 60_000);
    const done = await mk("COMPLETED", 5 * 3_600_000);

    const failed = await job.sweepStaleTranslationJobs();

    expect(failed).toBe(1);
    const read = (id: string) => prisma.translationJob.findUniqueOrThrow({ where: { id } });
    expect((await read(stale.id)).status).toBe("FAILED");
    expect((await read(stale.id)).finishedAt).not.toBeNull();
    expect((await read(young.id)).status).toBe("RUNNING");
    expect((await read(done.id)).status).toBe("COMPLETED");
  });

  it("🔴 F-188: the content sweep carries it", async () => {
    const stale = await prisma.translationJob.create({
      data: {
        entryId: sourceId,
        sourceLocale: "en",
        targetLocales: ["fa"],
        status: "RUNNING",
        startedAt: new Date(Date.now() - 3 * 3_600_000),
      },
    });
    await runDueContentSchedules();
    expect(
      (await prisma.translationJob.findUniqueOrThrow({ where: { id: stale.id } })).status,
    ).toBe("FAILED");
  });

  it("🔴 F-189: two starts of one selection at once make one job, and the other is told why", async () => {
    const start = () =>
      job.createTranslationJob(
        sourceId,
        { targetLocales: ["fa"] },
        authorId,
        rootAccess(),
        rootAccess(),
      );

    const results = await Promise.allSettled([start(), start()]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({
      statusCode: 409,
      messageKey: "translation_job.already_active",
    });
    expect(await prisma.translationJob.count({ where: { entryId: sourceId } })).toBe(1);
  });

  it("F-189: a second start while the first still waits is refused, and a finished one frees the locale", async () => {
    const first = await job.createTranslationJob(
      sourceId,
      { targetLocales: ["fa"] },
      authorId,
      rootAccess(),
      rootAccess(),
    );
    await expect(
      job.createTranslationJob(
        sourceId,
        { targetLocales: ["fa"] },
        authorId,
        rootAccess(),
        rootAccess(),
      ),
    ).rejects.toMatchObject({ messageKey: "translation_job.already_active" });

    await job.runTranslationJob(first.id);
    // The sister exists now, so naming it again needs force — and is then allowed.
    await expect(
      job.createTranslationJob(
        sourceId,
        { targetLocales: ["fa"], force: true },
        authorId,
        rootAccess(),
        rootAccess(),
      ),
    ).resolves.toHaveProperty("id");
  });
});
