import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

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
const registry = await import("../../src/services/automation/providers/registry.js");
const config = await import("../../src/services/automation/provider-config.service.js");
const { setFeature } = await import("../../src/services/features/feature-flags.service.js");
const { ProviderError } = await import("../../src/services/automation/providers/types.js");
const { bustLocaleConfig } = await import("../../src/services/i18n/locale-settings.js");

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

/**
 * The translation job (M45 T45.2c).
 *
 * One rule decides its shape and most of these assertions: **a sister is
 * written complete, or not at all.** The natural implementation — a loop that
 * writes each field as its answer arrives — produces half a Persian page with
 * no way to tell which half a machine wrote, and AC2 is what separates this
 * from that.
 *
 * The vendor is a fake ADAPTER here rather than a fake HTTP response, because
 * what is under test is the job's behaviour when a provider misbehaves in
 * specific ways — a per-item failure, a transient error, an item it never
 * answers — and driving those through an HTTP body would be testing the
 * adapter's parser twice. The adapter's own behaviour is asserted in
 * `automation-provider-seam.test.ts`, against a faked `fetch`.
 */
describe("the translation job", () => {
  let sourceId: string;
  let authorId: string;
  let typeId: string;

  /** A provider under the test's control. Registered per test, removed after. */
  const fake = {
    calls: [] as { targetLocale: string; keys: string[] }[],
    behaviour: "translate" as "translate" | "fail-item" | "omit-item" | "transient-then-ok",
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
        if (fake.behaviour === "transient-then-ok" && fake.attempts < 3) {
          return Promise.reject(new ProviderError("transient", "vendor hiccup"));
        }
        return Promise.resolve({
          items: input.items.map((item, index) => {
            if (fake.behaviour === "fail-item" && index === 0) {
              return { key: item.key, text: null, errorClass: "provider_error" };
            }
            if (fake.behaviour === "omit-item" && index === 0) {
              return { key: "something-else", text: "x" };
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

  const sisters = async () =>
    prisma.entry.findMany({
      where: { id: { not: sourceId }, contentTypeId: typeId },
      orderBy: { locale: "asc" },
    });

  /**
   * AC1 — a complete sister in every target locale.
   *
   * The platform KNOWS two locales (`src/i18n/locales.ts`: adding a third is a
   * translation file and another milestone's decision), so "three locales" is
   * asserted as "every locale asked for", and the multi-locale arithmetic is
   * asserted directly on `statusFor` below.
   */
  it("produces a complete draft sister in every target locale", async () => {
    const outcome = await run({ targetLocales: ["fa"] });

    expect(outcome.status).toBe("COMPLETED");
    const rows = await sisters();
    expect(rows.map((r) => r.locale)).toEqual(["fa"]);
    for (const row of rows) {
      const data = row.data as Record<string, string>;
      expect(data.headline).toBe(`${row.locale}:A coat`);
      expect(data.body).toBe(`${row.locale}:Wool, lined.`);
      // D45.1 — machine output lands as a draft, always.
      expect(row.status).toBe("DRAFT");
    }
  });

  it("🔴 writes a field kept to some with what the requester holds over the entry's organisation, not at the root", async () => {
    await prisma.contentTypeField.updateMany({
      where: { contentTypeId: typeId, field: { key: "headline" } },
      data: { writePermission: "orders.edit" },
    });
    const shop = await prisma.organization.create({ data: { key: "shop", name: "Shop" } });
    await prisma.entry.update({ where: { id: sourceId }, data: { organizationId: shop.id } });
    const role = (key: string, scope: "all_orgs" | null = null) =>
      prisma.role.create({
        data: { key, name: key, capabilities: { create: { capability: "orders:manage", scope } } },
      });
    const person = (email: string, data: object) =>
      prisma.user.create({ data: { email, role: "ADMIN", ...data } });
    const ask = async (userId: string) => {
      const created = await job.createTranslationJob(
        sourceId,
        { targetLocales: ["fa"], force: true },
        userId,
        rootAccess({ organizationId: shop.id }),
        rootAccess({ organizationId: shop.id }),
      );
      return (await job.runTranslationJob(created.id)).status;
    };

    const plain = await role("orders_plain");
    const atRoot = await person("root@example.test", {
      roleAssignments: { create: { roleId: plain.id } },
    });
    await expect(ask(atRoot.id)).rejects.toThrow();
    const invited = await person("shop@example.test", {
      memberships: { create: { organizationId: shop.id, roleId: plain.id } },
    });
    expect(await ask(invited.id)).toBe("COMPLETED");
    const everywhere = await person("all@example.test", {
      roleAssignments: { create: { roleId: (await role("orders_all", "all_orgs")).id } },
    });
    expect(await ask(everywhere.id)).toBe("COMPLETED");
  });

  /** AC2 — the one that separates this from a loop that writes as it goes. */
  it("writes no sister at all when one field fails", async () => {
    fake.behaviour = "fail-item";
    const outcome = await run({ targetLocales: ["fa"] });

    expect(outcome.status).toBe("FAILED");
    expect(await sisters()).toEqual([]);
    // And the reason is per field, so an operator knows which one.
    expect(outcome.results).toContainEqual({
      locale: "fa",
      path: "headline",
      ok: false,
      errorClass: "provider_error",
    });
  });

  it("treats a field the provider never mentioned as a failure, not as an absence", async () => {
    fake.behaviour = "omit-item";
    const outcome = await run({ targetLocales: ["fa"] });

    expect(outcome.status).toBe("FAILED");
    expect(await sisters()).toEqual([]);
    expect(outcome.results.some((r) => r.path === "headline" && r.errorClass === "no_answer")).toBe(
      true,
    );
  });

  it("distinguishes a partial run from a completed one and from a failed one", () => {
    // `PARTIAL` is a state of its own: some sisters were written and some were
    // not, and an operator has to be able to tell that from "all of them" and
    // from "none of them".
    expect(job.statusFor(2, 2)).toBe("COMPLETED");
    expect(job.statusFor(1, 2)).toBe("PARTIAL");
    expect(job.statusFor(0, 2)).toBe("FAILED");
    expect(job.statusFor(0, 0)).toBe("FAILED");
  });

  /** AC3 — a transient failure is retried and succeeds without duplicating. */
  it("retries a transient failure with backoff and writes exactly one sister", async () => {
    fake.behaviour = "transient-then-ok";
    const outcome = await run({ targetLocales: ["fa"] });

    expect(outcome.status).toBe("COMPLETED");
    expect(fake.attempts).toBe(3);
    expect((await sisters()).filter((r) => r.locale === "fa")).toHaveLength(1);
  });

  it("does not retry a terminal failure, so a bad key is not discovered three times", async () => {
    registry.addTestTranslationProvider({
      key: "fake",
      label: "Fake",
      credentialFields: [],
      translate: () => {
        fake.attempts += 1;
        return Promise.reject(new ProviderError("unauthorised", "no"));
      },
    });

    const outcome = await run({ targetLocales: ["fa"] });
    expect(outcome.status).toBe("FAILED");
    expect(fake.attempts).toBe(1);
    expect(outcome.results.every((r) => r.errorClass === "unauthorised")).toBe(true);
  });

  /** AC4 — the terminal failure is recorded per field and the JOB reports it. */
  it("keeps the per-field reasons on the job record after the queue has forgotten it", async () => {
    fake.behaviour = "fail-item";
    const created = await job.createTranslationJob(
      sourceId,
      { targetLocales: ["fa"] },
      authorId,
      rootAccess(),
      rootAccess(),
    );
    await job.runTranslationJob(created.id);

    const record = await job.readTranslationJob(created.id, {
      entryId: sourceId,
      access: rootAccess(),
    });
    expect(record.status).toBe("FAILED");
    expect(record.results.some((r) => r.errorClass === "provider_error")).toBe(true);
    expect(record.finishedAt).not.toBeNull();
  });

  /** AC5 — force. */
  it("does not overwrite an existing sister without force, and does with it", async () => {
    await run({ targetLocales: ["fa"] });
    const before = (await sisters())[0]!;

    // Somebody edits the sister by hand.
    await prisma.entry.update({
      where: { id: before.id },
      data: { data: { headline: "دست‌نویس", body: "دست‌نویس" } },
    });

    // Naming a locale that already has a sister, without force, is refused
    // before the job is even created — there is nothing to translate into.
    await expect(
      job.createTranslationJob(
        sourceId,
        { targetLocales: ["fa"] },
        authorId,
        rootAccess(),
        rootAccess(),
      ),
    ).rejects.toMatchObject({ messageKey: "translation_job.no_targets" });
    expect(
      (
        (await prisma.entry.findUniqueOrThrow({ where: { id: before.id } })).data as {
          headline: string;
        }
      ).headline,
    ).toBe("دست‌نویس");

    await run({ targetLocales: ["fa"], force: true });
    expect(
      (
        (await prisma.entry.findUniqueOrThrow({ where: { id: before.id } })).data as {
          headline: string;
        }
      ).headline,
    ).toBe("fa:A coat");
    // Overwritten, never duplicated.
    expect((await sisters()).filter((r) => r.locale === "fa")).toHaveLength(1);
  });

  /** `only` — the parameter T45.2e's "re-translate the stale ones" reads. */
  it("sends only the named fields when `only` is given", async () => {
    await run({ targetLocales: ["fa"], only: ["headline"] });
    expect(fake.calls[0]!.keys).toEqual(["headline"]);

    const sister = (await sisters())[0]!;
    const data = sister.data as Record<string, string>;
    expect(data.headline).toBe("fa:A coat");
    // The untouched field keeps the source's value, carried by the copier.
    expect(data.body).toBe("Wool, lined.");
  });

  /** AC6 — the write goes through the validated path, so validation cannot be skipped. */
  it("refuses a translation that would not pass the field's own validation", async () => {
    registry.addTestTranslationProvider({
      key: "fake",
      label: "Fake",
      credentialFields: [],
      translate: (input) =>
        Promise.resolve({
          items: input.items.map((item) => ({
            key: item.key,
            // `headline` is capped at 40 characters by its field definition.
            text: item.key === "headline" ? "x".repeat(200) : item.text,
          })),
          usage: { units: 10, unitKind: "characters" as const },
        }),
    });

    await expect(run({ targetLocales: ["fa"] })).rejects.toMatchObject({ statusCode: 422 });
  });

  /** AC7 — run twice, same outcome, nothing duplicated. */
  it("is idempotent: a second run produces the same sisters and duplicates nothing", async () => {
    await run({ targetLocales: ["fa"] });
    const first = await sisters();

    await run({ targetLocales: ["fa"], force: true });
    const second = await sisters();

    expect(second.map((r) => r.id).sort()).toEqual(first.map((r) => r.id).sort());
    expect(second).toHaveLength(1);
  });

  it("refuses a job with nothing to translate into", async () => {
    await run({ targetLocales: ["fa"] });
    await expect(
      job.createTranslationJob(sourceId, {}, authorId, rootAccess(), rootAccess()),
    ).rejects.toMatchObject({
      messageKey: "translation_job.no_targets",
    });
  });

  it("records what the run cost in the shared ledger, against the entry", async () => {
    await run({ targetLocales: ["fa"] });
    const rows = await prisma.modelUsage.findMany();
    expect(rows).toHaveLength(1);
    expect(rows.every((r) => r.purpose === "translation")).toBe(true);
    expect(rows.every((r) => r.targetId === sourceId)).toBe(true);
    expect(rows.every((r) => r.outcome === "OK")).toBe(true);
  });

  it("reaches no provider when the kill switch goes off after the start, and leaves no sister", async () => {
    // F-333: a START with the switch off is refused at once (the endpoint
    // tests hold that); this is the run that was queued before it went off.
    const created = await job.createTranslationJob(
      sourceId,
      { targetLocales: ["fa"] },
      authorId,
      rootAccess(),
      rootAccess(),
    );
    await setFeature("content_automation", false, { id: "system" });
    const outcome = await job.runTranslationJob(created.id);
    expect(outcome.status).toBe("FAILED");
    expect(fake.calls).toEqual([]);
    expect(await sisters()).toEqual([]);
  });

  it("queues the job rather than running it on the request path", async () => {
    const requested = await job.requestTranslation(
      sourceId,
      { targetLocales: ["fa"] },
      authorId,
      rootAccess(),
      rootAccess(),
    );
    expect(mockQueues.contentTranslationQueue.add).toHaveBeenCalledWith("translate", {
      jobId: requested.id,
    });
    // Nothing ran, and the row exists so a crash before the worker picks it up
    // leaves something an operator can see.
    expect(await sisters()).toEqual([]);
    expect(
      (await job.readTranslationJob(requested.id, { entryId: sourceId, access: rootAccess() }))
        .status,
    ).toBe("QUEUED");
  });
});
