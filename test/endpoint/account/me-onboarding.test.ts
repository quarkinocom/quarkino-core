import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");
const { setFeature } = await import("../../../src/services/features/feature-flags.service.js");

/**
 * Endpoint QA for the first-run tour (M30 T30.170 / issue #790).
 *
 * The interesting failures are not inside one response, they are BETWEEN two:
 * the tour is edited after people have walked it, and the question is whether
 * their progress survives. So most scenarios here are two-phase — read, change
 * the content the way an editor would, read again — because a single-call test
 * would be green against an implementation keyed on entry ids, which is the
 * exact mistake the design refuses.
 */

let app: FastifyInstance;
const unique = () => Math.random().toString(36).slice(2, 10);

interface StepSpec {
  key: string | null;
  title?: string;
  body?: string;
  target?: string;
  feature?: string;
  status?: "PUBLISHED" | "DRAFT";
  locale?: string;
}

/** The `tour` content type, created the way the seed does. */
async function tourType(over: { isActive?: boolean } = {}) {
  return prisma.contentType.create({
    data: {
      key: "tour",
      name: "Tour",
      kind: "COLLECTION",
      isActive: over.isActive ?? true,
      config: {},
    },
  });
}

/** One authored step, as an entry of the tour type. */
async function step(contentTypeId: string, spec: StepSpec) {
  const data: Record<string, unknown> = {};
  if (spec.key !== null) data.step_key = spec.key;
  if (spec.body) data.step_body = spec.body;
  if (spec.target) data.step_target = spec.target;
  if (spec.feature) data.step_feature = spec.feature;
  return prisma.entry.create({
    data: {
      contentTypeId,
      title: spec.title ?? `Step ${spec.key}`,
      slug: `step-${unique()}`,
      status: spec.status ?? "PUBLISHED",
      locale: spec.locale ?? "en",
      data: data as Prisma.InputJsonObject,
    },
  });
}

/** A tour of three ordinary steps, plus the type they belong to. */
async function threeSteps() {
  const type = await tourType();
  const keys = [`intro_${unique()}`, `cases_${unique()}`, `done_${unique()}`];
  for (const [index, key] of keys.entries()) {
    await step(type.id, { key, title: `Step ${index + 1}`, body: `Body ${index + 1}` });
  }
  return { type, keys };
}

const read = (cookie?: string, headers: Record<string, string> = {}) =>
  app.inject({
    method: "GET",
    url: "/me/onboarding",
    headers: { ...(cookie ? { cookie } : {}), ...headers },
  });

const complete = (stepKey: unknown, cookie?: string, body?: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: "/me/onboarding/complete",
    ...(cookie ? { headers: { cookie } } : {}),
    payload: body ?? { stepKey },
  });

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

describe("GET /me/onboarding — a tour that is content, and a contract that spans its edits", () => {
  it("S1 200 — the authored steps come back whole, and nothing is complete yet", async () => {
    const user = await asUser(app);
    const { keys } = await threeSteps();

    const res = await read(user.cookie);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.steps.map((s: { key: string }) => s.key)).toEqual(keys);
    expect(body).toMatchObject({ completedCount: 0, totalCount: 3, locale: "en" });
    expect(body.steps[0]).toMatchObject({ title: "Step 1", body: "Body 1", completed: false });
    expect(body.steps[0].completedAt).toBeNull();
  });

  it("S2 200 — a DIFFERENT input: one step already done", async () => {
    const user = await asUser(app);
    const { keys } = await threeSteps();
    await prisma.onboardingProgress.create({ data: { userId: user.id, stepKey: keys[1]! } });

    const body = (await read(user.cookie)).json();
    expect(body.completedCount).toBe(1);
    expect(body.totalCount).toBe(3);
    const done = body.steps.find((s: { key: string }) => s.key === keys[1]);
    expect(done.completed).toBe(true);
    expect(done.completedAt, "a finished step carries when it was finished").toBeTruthy();
  });

  it("S3 200 🔴 — an instance with no tour authored is a state, not an error (AC1)", async () => {
    const user = await asUser(app);
    const res = await read(user.cookie);
    expect(res.statusCode, "a 404 would make every first-run panel special-case this").toBe(200);
    expect(res.json()).toEqual({ locale: "en", steps: [], completedCount: 0, totalCount: 0 });
  });

  it("S4 200 🔴 — an inactive type and a tour of drafts are the same empty tour (AC1)", async () => {
    const user = await asUser(app);
    const inactive = await tourType({ isActive: false });
    await step(inactive.id, { key: `hidden_${unique()}` });
    expect((await read(user.cookie)).json()).toMatchObject({ steps: [], totalCount: 0 });

    await prisma.entry.deleteMany({});
    await prisma.contentType.deleteMany({});
    const type = await tourType();
    await step(type.id, { key: `draft_${unique()}`, status: "DRAFT" });
    const res = await read(user.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ steps: [], totalCount: 0 });
  });

  it("S5 200 🔴 — a step about a switched-off feature leaves the denominator too (AC4)", async () => {
    const user = await asUser(app);
    const type = await tourType();
    const always = `always_${unique()}`;
    await step(type.id, { key: always });
    await step(type.id, { key: `reviews_${unique()}`, feature: "reviews" });
    await step(type.id, { key: `typo_${unique()}`, feature: `no_such_feature_${unique()}` });

    await setFeature("reviews", false, { id: "system" });
    try {
      const body = (await read(user.cookie)).json();
      expect(
        body.steps.map((s: { key: string }) => s.key),
        "both are hidden",
      ).toEqual([always]);
      expect(body.totalCount, "a tour stuck at four of five is a bar that never fills").toBe(1);

      await complete(always, user.cookie);
      const after = (await read(user.cookie)).json();
      expect([after.completedCount, after.totalCount], "and it can still reach the end").toEqual([
        1, 1,
      ]);
    } finally {
      await setFeature("reviews", true, { id: "system" });
    }
  });

  it("S6 200 🔴 — a fallback says it fell back, and the envelope echoes what was asked (AC7)", async () => {
    const user = await asUser(app);
    const type = await tourType();
    const translated = `translated_${unique()}`;
    const untranslated = `untranslated_${unique()}`;
    const english = await step(type.id, { key: translated, title: "In English" });
    await step(type.id, { key: untranslated, title: "Only English" });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        translationGroupId: english.translationGroupId,
        title: "به فارسی",
        slug: `step-fa-${unique()}`,
        status: "PUBLISHED",
        locale: "fa",
        data: { step_key: translated } as Prisma.InputJsonObject,
      },
    });

    const body = (await read(user.cookie, { "accept-language": "fa" })).json();
    expect(body.locale, "the envelope echoes the locale that was negotiated").toBe("fa");
    const byKey = Object.fromEntries(
      body.steps.map((s: { key: string; locale: string; title: string }) => [s.key, s]),
    );
    expect(byKey[translated]).toMatchObject({ locale: "fa", title: "به فارسی" });
    expect(
      byKey[untranslated],
      "an untranslated step must look untranslated, not merely arrive",
    ).toMatchObject({ locale: "en", title: "Only English" });
    expect(
      body.steps.map((s: { key: string }) => s.key),
      "the default locale is the spine, so the tour is the same LENGTH in every language",
    ).toEqual([translated, untranslated]);
  });

  it("S7 200 🔴 — another account's finished tour is not this account's (AC5)", async () => {
    const user = await asUser(app);
    const other = await asUser(app);
    const { keys } = await threeSteps();
    for (const key of keys) {
      await prisma.onboardingProgress.create({ data: { userId: other.id, stepKey: key } });
    }

    const res = await read(user.cookie);
    expect(res.json().completedCount, "progress is read from the session and nowhere else").toBe(0);
    expect(res.body, "and no id of theirs appears anywhere in the body").not.toContain(other.id);
    expect((await read(other.cookie)).json().completedCount).toBe(3);
  });

  it("S8 401 — no credentials, then a garbage token", async () => {
    const anon = await read();
    expectError(anon, 401);
    expect(anon.json().error.details?.fields).toBeUndefined();
    expectError(await read("access_token=not-a-jwt"), 401);
  });

  it("S9 200 🔴 — a step with no authored key is not a step", async () => {
    const user = await asUser(app);
    const type = await tourType();
    const real = `real_${unique()}`;
    await step(type.id, { key: real });
    await step(type.id, { key: null, title: "No key at all" });
    await step(type.id, { key: "   ", title: "Blank key" });

    const body = (await read(user.cookie)).json();
    expect(
      body.steps.map((s: { key: string }) => s.key),
      "a synthesised key would look complete-able and lose the completion on the next re-author",
    ).toEqual([real]);
    expect(body.totalCount).toBe(1);
  });

  it.skip("S11 200 🔴 — a tour of twenty-one steps is a tour of twenty-one steps — see #916", async () => {
    // `listTourSpine` calls `listEntries` with no `take`, and that helper
    // defaults to 20. So the twenty-first step and everything after it is
    // invisible AND uncompletable — `completeOnboardingStep` checks the same
    // truncated spine and answers 404 for a step the editor can see in the
    // panel. The response schema's own comment says a tour is deliberately not
    // paginated and the bound is authorial; a shared helper's default says
    // otherwise, one layer down.
    const user = await asUser(app);
    const type = await tourType();
    const keys: string[] = [];
    for (let n = 0; n < 21; n += 1) {
      const key = `step_${n}_${unique()}`;
      keys.push(key);
      await step(type.id, { key, title: `Step ${n}` });
    }

    const body = (await read(user.cookie)).json();
    expect(body.totalCount, "an authored step the editor can see must be in the tour").toBe(21);
    expect(body.steps.map((s: { key: string }) => s.key)).toEqual(keys);
    expect(
      (await complete(keys[20], user.cookie)).statusCode,
      "and a step nobody can reach cannot be completed either",
    ).toBe(200);
  });

  it("S10 200 🔴 — the response names no person and no row (AC5)", async () => {
    const user = await asUser(app);
    const { type, keys } = await threeSteps();
    await prisma.onboardingProgress.create({ data: { userId: user.id, stepKey: keys[0]! } });
    const entries = await prisma.entry.findMany({ where: { contentTypeId: type.id } });

    const res = await read(user.cookie);
    for (const [what, secret] of [
      ["the caller's id", user.id],
      ["the caller's address", user.email],
      ["an entry id", entries[0]!.id],
    ] as const) {
      expect(res.body, `${what} reached the tour`).not.toContain(secret);
    }
    expect(Object.keys(res.json()).sort()).toEqual([
      "completedCount",
      "locale",
      "steps",
      "totalCount",
    ]);
    expectNoPii(res.json());
  });
});

describe("POST /me/onboarding/complete — idempotent, spine-checked, and keyed on the authored key", () => {
  it("S1 200 — a known step is recorded, and the whole tour comes back", async () => {
    const user = await asUser(app);
    const { keys } = await threeSteps();

    const res = await complete(keys[0], user.cookie);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.completedCount).toBe(1);
    expect(body.totalCount, "the counts and the steps come from one place").toBe(3);
    expect(body.steps[0]).toMatchObject({ key: keys[0], completed: true });

    const row = await prisma.onboardingProgress.findFirstOrThrow({
      where: { userId: user.id, stepKey: keys[0]! },
    });
    expect(row.completedAt).toBeTruthy();
  });

  it("S2 200 🔴 — completing twice keeps the ORIGINAL time (AC2)", async () => {
    const user = await asUser(app);
    const { keys } = await threeSteps();

    const first = await complete(keys[0], user.cookie);
    const firstAt = first.json().steps[0].completedAt;
    const firstRow = await prisma.onboardingProgress.findFirstOrThrow({
      where: { userId: user.id, stepKey: keys[0]! },
    });

    const second = await complete(keys[0], user.cookie);
    expect(second.statusCode, "a re-post is not an error").toBe(200);
    expect(
      second.json().steps[0].completedAt,
      "a timestamp that moves is a fact about the retry, not about the person",
    ).toBe(firstAt);
    expect(second.json().completedCount, "and no second row was created").toBe(1);

    const secondRow = await prisma.onboardingProgress.findFirstOrThrow({
      where: { userId: user.id, stepKey: keys[0]! },
    });
    expect(secondRow.completedAt).toEqual(firstRow.completedAt);
    expect(await prisma.onboardingProgress.count({ where: { userId: user.id } })).toBe(1);
  });

  it("S3 200 — a DIFFERENT input: the rest of the tour, to the end", async () => {
    const user = await asUser(app);
    const { keys } = await threeSteps();

    for (const key of keys) await complete(key, user.cookie);
    const body = (await read(user.cookie)).json();
    expect([body.completedCount, body.totalCount]).toEqual([3, 3]);
    expect(body.steps.every((s: { completed: boolean }) => s.completed)).toBe(true);
  });

  it("S4 404 🔴 — a key no authored step carries writes nothing (AC6)", async () => {
    const user = await asUser(app);
    await threeSteps();

    expectError(await complete(`invented_${unique()}`, user.cookie), 404);
    expect(
      await prisma.onboardingProgress.count(),
      "otherwise the table grows rows nothing can ever read",
    ).toBe(0);
  });

  it("S5 404 🔴 — with no tour at all there is no step to name", async () => {
    const user = await asUser(app);
    // AC 1 asks for an empty tour rather than an error; AC 6 asks for a 404 on
    // an unknown key. On an instance with no tour every key is unknown, so the
    // read is the empty one and the write is a 404 — recorded because the two
    // criteria look like they disagree.
    expect((await read(user.cookie)).statusCode).toBe(200);
    expectError(await complete(`anything_${unique()}`, user.cookie), 404);
    expect(await prisma.onboardingProgress.count()).toBe(0);
  });

  it("S6 200 🔴 — a step hidden by a feature flag can still be completed", async () => {
    const user = await asUser(app);
    const type = await tourType();
    const hidden = `reviews_${unique()}`;
    await step(type.id, { key: `always_${unique()}` });
    await step(type.id, { key: hidden, feature: "reviews" });

    await setFeature("reviews", false, { id: "system" });
    try {
      expect(
        (await read(user.cookie)).json().steps.map((s: { key: string }) => s.key),
      ).not.toContain(hidden);
      // The key is checked against the SPINE, so a client a moment behind is
      // not refused for something an operator changed after it read the tour.
      const res = await complete(hidden, user.cookie);
      expect(res.statusCode, res.body).toBe(200);
      expect(
        await prisma.onboardingProgress.count({ where: { userId: user.id, stepKey: hidden } }),
      ).toBe(1);
    } finally {
      await setFeature("reviews", true, { id: "system" });
    }
  });

  it("S7 200 🔴 — a step re-created under the same key keeps its progress (AC3)", async () => {
    const user = await asUser(app);
    const type = await tourType();
    const key = `intro_${unique()}`;
    const original = await step(type.id, { key, title: "First draft" });

    await complete(key, user.cookie);
    const completedAt = (
      await prisma.onboardingProgress.findFirstOrThrow({ where: { userId: user.id, stepKey: key } })
    ).completedAt;

    // An editor deletes the step and writes it again — a new entry, a new id,
    // the same authored key. Keying progress on the entry id would reset
    // everybody here, which is the whole reason the key exists.
    await prisma.entry.delete({ where: { id: original.id } });
    const recreated = await step(type.id, { key, title: "Rewritten" });
    expect(recreated.id, "a genuinely new row").not.toBe(original.id);

    const body = (await read(user.cookie)).json();
    expect(body.steps[0]).toMatchObject({ key, title: "Rewritten", completed: true });
    expect(new Date(body.steps[0].completedAt).getTime(), "and the original time survives").toBe(
      completedAt.getTime(),
    );
  });

  it("S8 200 🔴 — a step added after somebody finished is incomplete for them (AC3)", async () => {
    const user = await asUser(app);
    const { type, keys } = await threeSteps();
    for (const key of keys) await complete(key, user.cookie);
    expect((await read(user.cookie)).json()).toMatchObject({ completedCount: 3, totalCount: 3 });

    const added = `new_${unique()}`;
    await step(type.id, { key: added, title: "Added later" });

    const body = (await read(user.cookie)).json();
    expect(
      [body.completedCount, body.totalCount],
      "they see the tour again, at the new step",
    ).toEqual([3, 4]);
    expect(body.steps.find((s: { key: string }) => s.key === added).completed).toBe(false);
  });

  it("S9 200 🔴 — translating a completed step does not re-run it (AC3)", async () => {
    const user = await asUser(app);
    const type = await tourType();
    const key = `intro_${unique()}`;
    const english = await step(type.id, { key, title: "In English" });
    await complete(key, user.cookie);

    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        translationGroupId: english.translationGroupId,
        title: "به فارسی",
        slug: `step-fa-${unique()}`,
        status: "PUBLISHED",
        locale: "fa",
        data: { step_key: key } as Prisma.InputJsonObject,
      },
    });

    const fa = (await read(user.cookie, { "accept-language": "fa" })).json();
    expect(
      fa.steps[0],
      "sisters share one key, so switching language is not a reset",
    ).toMatchObject({
      key,
      locale: "fa",
      completed: true,
    });
    expect(fa.completedCount).toBe(1);
    expect(await prisma.onboardingProgress.count({ where: { userId: user.id } })).toBe(1);
  });

  it("S10 400 — the body is closed, and the key is bounded", async () => {
    const user = await asUser(app);
    await threeSteps();

    expectValidationError(await complete("", user.cookie), "stepKey");
    expectValidationError(await complete(undefined, user.cookie, {}), "stepKey");
    expectValidationError(
      await complete(undefined, user.cookie, { stepKey: "a", extra: 1 }),
      "extra",
    );
    expectValidationError(await complete("x".repeat(129), user.cookie), "stepKey");
    expect(await prisma.onboardingProgress.count()).toBe(0);
  });

  it("S11 401 — no credentials, then a garbage token", async () => {
    const { keys } = await threeSteps();
    expectError(await complete(keys[0]), 401);
    expectError(await complete(keys[0], "access_token=not-a-jwt"), 401);
    expect(await prisma.onboardingProgress.count()).toBe(0);
  });

  it("S12 200 🔴 — two accounts, two tours, and no way to name the other (AC5)", async () => {
    const one = await asUser(app);
    const two = await asUser(app);
    const { keys } = await threeSteps();

    await complete(keys[0], one.cookie);
    await complete(keys[2], two.cookie);

    const first = (await read(one.cookie)).json();
    const second = (await read(two.cookie)).json();
    expect(first.steps.map((s: { completed: boolean }) => s.completed)).toEqual([
      true,
      false,
      false,
    ]);
    expect(second.steps.map((s: { completed: boolean }) => s.completed)).toEqual([
      false,
      false,
      true,
    ]);

    const rows = await prisma.onboardingProgress.findMany({ orderBy: { completedAt: "asc" } });
    expect(rows.map((r) => r.userId)).toEqual([one.id, two.id]);
  });
});
