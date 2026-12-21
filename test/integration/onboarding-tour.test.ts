import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The first-run tour, end to end (M62b T62.7, #8).
 *
 * ## What this file is defending
 *
 * A tour is edited AFTER people have walked it. That is the whole difficulty:
 * every other property here — the localisation, the feature filter, the empty
 * instance — is visible the first time somebody opens the panel, and the one
 * that is not is progress surviving a re-author. It fails silently, months
 * later, for everybody at once, and it looks exactly like a working tour until
 * an instance improves its own onboarding.
 *
 * So the load-bearing case deletes a step and re-creates it under the same key
 * with a fresh entry id, and asserts the completion is still there. It is the
 * one that fails the moment progress is keyed by entry id.
 *
 * The rest of the file is the contract T62.7 AC 6 asks to be written down
 * rather than left emergent: a new step is incomplete, a translated step is not
 * a second step, and a removed step's row is harmless.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asGuest, asUser } = await import("../helpers/actors.js");
const { tourFields, tourType } =
  await import("../../src/services/content/onboarding/reference-data.js");
const { TOUR_TYPE_KEY } =
  await import("../../src/services/content/onboarding/onboarding.service.js");
const { syncReference } = await import("../helpers/reference.js");
const { upsertFeatureFlag } =
  await import("../../src/repositories/features/feature-flag.repository.js");
const { bustFeatureStatesCache } = await import("../../src/lib/cache/feature-flags-cache.js");

interface Step {
  key: string;
  title: string;
  body: string | null;
  target: string | null;
  locale: string;
  completed: boolean;
  completedAt: string | null;
}
interface Tour {
  locale: string;
  steps: Step[];
  completedCount: number;
  totalCount: number;
}

let typeId: string;

/**
 * Authors one step, exactly as an editor would: an entry of the seeded `tour`
 * type carrying an authored `step_key`. Returns the entry so a test can delete
 * it and re-create it under the same key.
 */
async function authorStep(opts: {
  key: string;
  title?: string;
  locale?: string;
  sortOrder?: number;
  feature?: string;
  translationGroupId?: string;
  status?: "PUBLISHED" | "DRAFT";
}) {
  const locale = opts.locale ?? "en";
  return prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title: opts.title ?? `Step ${opts.key}`,
      slug: `${opts.key}-${locale}`,
      urlEncode: `${opts.key}-${locale}`,
      locale,
      status: opts.status ?? "PUBLISHED",
      sortOrder: opts.sortOrder ?? 0,
      ...(opts.translationGroupId ? { translationGroupId: opts.translationGroupId } : {}),
      data: {
        step_key: opts.key,
        step_body: `Body for ${opts.key} (${locale})`,
        step_target: `#${opts.key}`,
        ...(opts.feature ? { step_feature: opts.feature } : {}),
      },
    },
  });
}

describe("the first-run tour (T62.7)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    vi.clearAllMocks();
    await syncReference(tourFields, tourType);
    typeId = (await prisma.contentType.findUniqueOrThrow({ where: { key: TOUR_TYPE_KEY } })).id;
  });

  async function readTour(cookie: string | undefined, query = ""): Promise<Tour> {
    const res = await app.inject({
      method: "GET",
      url: `/me/onboarding${query}`,
      ...(cookie ? { headers: { cookie } } : {}),
    });
    expect(res.statusCode).toBe(200);
    return res.json() as Tour;
  }

  async function complete(cookie: string, stepKey: string) {
    return app.inject({
      method: "POST",
      url: "/me/onboarding/complete",
      headers: { cookie },
      payload: { stepKey },
    });
  }

  // --- AC 3: the empty instance ------------------------------------------

  it("answers an empty tour, not a 404, on an instance with no steps authored", async () => {
    const { cookie } = await asUser(app);
    const tour = await readTour(cookie);
    expect(tour).toMatchObject({ steps: [], totalCount: 0, completedCount: 0 });
  });

  it("answers an empty tour when the content type itself was never seeded", async () => {
    // The other shape of "no tour": an instance that never got the type at all.
    // A 404 here would make a first-run panel special-case its own first run.
    await prisma.contentType.delete({ where: { id: typeId } });
    const { cookie } = await asUser(app);
    expect((await readTour(cookie)).steps).toEqual([]);
  });

  it("is 401 for a guest on both endpoints", async () => {
    await authorStep({ key: "welcome" });
    const read = await app.inject({ method: "GET", url: "/me/onboarding", ...asGuest() });
    const write = await app.inject({
      method: "POST",
      url: "/me/onboarding/complete",
      payload: { stepKey: "welcome" },
    });
    expect([read.statusCode, write.statusCode]).toEqual([401, 401]);
  });

  // --- AC 1: locale, through the existing resolution ----------------------

  it("serves a step in the asked-for locale and reports the locale it served", async () => {
    const en = await authorStep({ key: "welcome", title: "Welcome", sortOrder: 0 });
    await authorStep({
      key: "welcome",
      title: "خوش آمدید",
      locale: "fa",
      translationGroupId: en.translationGroupId,
    });
    const { cookie } = await asUser(app);

    const fa = await readTour(cookie, "?locale=fa");
    expect(fa.steps[0]).toMatchObject({ key: "welcome", title: "خوش آمدید", locale: "fa" });

    const english = await readTour(cookie, "?locale=en");
    expect(english.steps[0]).toMatchObject({ title: "Welcome", locale: "en" });
  });

  it("falls back to the default locale for an untranslated step, and says so", async () => {
    await authorStep({ key: "welcome", title: "Welcome", sortOrder: 0 });
    const { cookie } = await asUser(app);

    const [step] = (await readTour(cookie, "?locale=fa")).steps;
    // The fallback is VISIBLE: a client can tell this step is not translated
    // rather than showing English text under a Persian heading with no signal.
    expect(step).toMatchObject({ title: "Welcome", locale: "en" });
  });

  it("does not shorten the tour in an under-translated locale", async () => {
    // The spine is the default locale, so a language with one of three steps
    // translated still has three steps. Listing in the reader's locale instead
    // would silently drop the other two.
    await authorStep({ key: "a", sortOrder: 0 });
    const b = await authorStep({ key: "b", sortOrder: 1 });
    await authorStep({ key: "c", sortOrder: 2 });
    await authorStep({ key: "b", locale: "fa", translationGroupId: b.translationGroupId });
    const { cookie } = await asUser(app);

    const tour = await readTour(cookie, "?locale=fa");
    expect(tour.steps.map((s) => s.key)).toEqual(["a", "b", "c"]);
    expect(tour.steps.map((s) => s.locale)).toEqual(["en", "fa", "en"]);
  });

  it("omits a draft step and a step with no authored key", async () => {
    await authorStep({ key: "live", sortOrder: 0 });
    await authorStep({ key: "hidden", sortOrder: 1, status: "DRAFT" });
    await prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: "Half-written",
        slug: "half",
        urlEncode: "half",
        locale: "en",
        status: "PUBLISHED",
        sortOrder: 2,
        data: { step_body: "no key yet" },
      },
    });
    const { cookie } = await asUser(app);
    expect((await readTour(cookie)).steps.map((s) => s.key)).toEqual(["live"]);
  });

  it("serves a tour longer than the shared lister's default page (#916)", async () => {
    /*
     * 🔴 Twenty-five steps, and twenty is the number that matters: the spine is
     * read with the shared entry lister, which applies `take: params.take ?? 20`
     * when the caller states no bound. A tour of twenty-five silently became a
     * tour of twenty — a new operator finished a walkthrough that stopped five
     * steps short and was told nothing, because `totalCount` counted the
     * truncated list too and so agreed with itself.
     *
     * The fixture is deliberately just over the default rather than far over
     * it: a 25-step tour fails only against 20, so the assertion cannot pass by
     * landing on some other bound.
     */
    for (let i = 0; i < 25; i++) await authorStep({ key: `step-${i}`, sortOrder: i });
    const { cookie } = await asUser(app);
    const tour = await readTour(cookie);
    expect(tour.steps).toHaveLength(25);
    expect(tour.totalCount, "the count counted the truncated list too").toBe(25);
    expect(tour.steps.map((s) => s.key)).toContain("step-24");
  });

  // --- AC 4: the feature filter -------------------------------------------

  it("omits a step aimed at a feature this instance has disabled", async () => {
    await authorStep({ key: "welcome", sortOrder: 0 });
    await authorStep({ key: "subscribe", sortOrder: 1, feature: "newsletter" });
    const { cookie } = await asUser(app);

    expect((await readTour(cookie)).steps.map((s) => s.key)).toEqual(["welcome", "subscribe"]);

    await upsertFeatureFlag("newsletter", false, null);
    await bustFeatureStatesCache();

    const after = await readTour(cookie);
    expect(after.steps.map((s) => s.key)).toEqual(["welcome"]);
    // Excluded from the DENOMINATOR too, so a tour whose instance switched a
    // surface off can still reach 100 %.
    expect(after.totalCount).toBe(1);
  });

  it("omits a step naming a feature no registry knows", async () => {
    // A typo hides a step rather than pointing a new operator at a surface that
    // does not exist — the same answer `isFeatureEnabled` gives everywhere else.
    await authorStep({ key: "welcome", sortOrder: 0 });
    await authorStep({ key: "ghost", sortOrder: 1, feature: "no_such_feature" });
    const { cookie } = await asUser(app);
    expect((await readTour(cookie)).steps.map((s) => s.key)).toEqual(["welcome"]);
  });

  // --- AC 2: progress, and its idempotence --------------------------------

  it("persists progress and returns it, and completing twice is idempotent", async () => {
    await authorStep({ key: "welcome", sortOrder: 0 });
    await authorStep({ key: "profile", sortOrder: 1 });
    const { cookie } = await asUser(app);

    const first = await complete(cookie, "welcome");
    expect(first.statusCode).toBe(200);
    const firstTour = first.json() as Tour;
    expect(firstTour.completedCount).toBe(1);
    expect(firstTour.totalCount).toBe(2);
    const firstAt = firstTour.steps.find((s) => s.key === "welcome")!.completedAt;

    const again = await complete(cookie, "welcome");
    expect(again.statusCode).toBe(200);
    expect((again.json() as Tour).steps.find((s) => s.key === "welcome")!.completedAt).toBe(
      firstAt,
    );
    // One row, not two, and the ORIGINAL time — asserted over the table, since
    // an upsert that refreshed the timestamp would look identical in the body.
    const rows = await prisma.onboardingProgress.findMany({ where: { stepKey: "welcome" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.completedAt.toISOString()).toBe(firstAt);

    expect((await readTour(cookie)).steps.find((s) => s.key === "welcome")!.completed).toBe(true);
  });

  it("refuses a step key no authored step carries", async () => {
    await authorStep({ key: "welcome" });
    const { cookie } = await asUser(app);
    const res = await complete(cookie, "invented");
    expect(res.statusCode).toBe(404);
    // And nothing was stored: an accepted unknown key is a row nothing can read.
    expect(await prisma.onboardingProgress.count()).toBe(0);
  });

  it("accepts a step whose feature was switched off after the client last read", async () => {
    // The client is a moment behind, not wrong. The key is checked against the
    // authored steps, not against the filtered tour.
    await authorStep({ key: "subscribe", feature: "newsletter" });
    const { cookie } = await asUser(app);
    await upsertFeatureFlag("newsletter", false, null);
    await bustFeatureStatesCache();

    expect((await complete(cookie, "subscribe")).statusCode).toBe(200);
    expect(await prisma.onboardingProgress.count()).toBe(1);
  });

  // --- AC 6: the contract when the tour changes ---------------------------

  it("keeps progress when a step is deleted and re-created under the same key", async () => {
    const original = await authorStep({ key: "welcome", title: "Welcome" });
    const { cookie } = await asUser(app);
    await complete(cookie, "welcome");

    // The editor rewrites the step: a new entry, a new id, the same key.
    await prisma.entry.delete({ where: { id: original.id } });
    const rewritten = await authorStep({ key: "welcome", title: "Welcome aboard" });
    expect(rewritten.id).not.toBe(original.id);

    const tour = await readTour(cookie);
    expect(tour.steps[0]).toMatchObject({ title: "Welcome aboard", completed: true });
    expect(tour.completedCount).toBe(1);
  });

  it("marks a step added after the tour was finished as incomplete", async () => {
    await authorStep({ key: "welcome", sortOrder: 0 });
    const { cookie } = await asUser(app);
    await complete(cookie, "welcome");
    expect((await readTour(cookie)).completedCount).toBe(1);

    await authorStep({ key: "whats-new", sortOrder: 1 });
    const tour = await readTour(cookie);
    expect(tour.totalCount).toBe(2);
    expect(tour.completedCount).toBe(1);
    expect(tour.steps.find((s) => s.key === "whats-new")!.completed).toBe(false);
  });

  it("does not re-run a completed step in another language", async () => {
    const en = await authorStep({ key: "welcome" });
    await authorStep({ key: "welcome", locale: "fa", translationGroupId: en.translationGroupId });
    const { cookie } = await asUser(app);
    await complete(cookie, "welcome");
    expect((await readTour(cookie, "?locale=fa")).steps[0]!.completed).toBe(true);
  });

  it("leaves a removed step's progress row harmless, and restores it on re-add", async () => {
    const step = await authorStep({ key: "retired" });
    const { cookie } = await asUser(app);
    await complete(cookie, "retired");

    await prisma.entry.delete({ where: { id: step.id } });
    const empty = await readTour(cookie);
    expect(empty.steps).toEqual([]);
    // The row survives on purpose: an editor who deleted a step by mistake gets
    // everybody's progress back when they put it there again.
    expect(await prisma.onboardingProgress.count()).toBe(1);

    await authorStep({ key: "retired" });
    expect((await readTour(cookie)).steps[0]!.completed).toBe(true);
  });

  // --- AC 5: 🔒 progress is the actor's ------------------------------------

  it("scopes progress to the actor, with no request field naming a user", async () => {
    await authorStep({ key: "welcome" });
    const alice = await asUser(app);
    const bob = await asUser(app);
    await complete(alice.cookie, "welcome");

    expect((await readTour(alice.cookie)).steps[0]!.completed).toBe(true);
    expect((await readTour(bob.cookie)).steps[0]!.completed).toBe(false);
    expect(await prisma.onboardingProgress.count()).toBe(1);
  });

  it("has no user-naming parameter on either endpoint — asserted by absence", async () => {
    // The strongest form of AC 5: there is no ownership check to forget,
    // because there is nothing to point at somebody else with. A body field or
    // path segment added later fails this.
    const spec = app.swagger() as unknown as {
      paths: Record<
        string,
        Record<string, { parameters?: { name: string }[]; requestBody?: unknown }>
      >;
    };
    // The answer is in the reader's language (#87), which names nobody.
    const onlyTheLanguage = [{ $ref: "#/components/parameters/AcceptLanguage" }];
    const read = spec.paths["/me/onboarding"]!.get!;
    expect(read.parameters ?? []).toEqual(onlyTheLanguage);
    expect(read.requestBody).toBeUndefined();

    const write = spec.paths["/me/onboarding/complete"]!.post!;
    expect(write.parameters ?? []).toEqual(onlyTheLanguage);
    expect(JSON.stringify(write.requestBody)).not.toMatch(/user|account|customer/i);
  });
});
