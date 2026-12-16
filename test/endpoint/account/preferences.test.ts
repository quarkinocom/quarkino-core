import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The account holder's own choices (M34 T34.6a).
 *
 * The registry is the whole point of the task, so most of these assertions are
 * about what a JSON column is NOT allowed to become: a bag anybody can write
 * anything into, a bag that keeps answering questions the product stopped
 * asking, and a bag one account can read out of another.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser, asGuest } = await import("../../helpers/actors.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");
// Every preference the core has: this file's app runs every module (M72 T72.1).
const preferenceDefinitions = (
  await import("../../../src/services/account/preferences/registry.js")
).preferenceDefinitions();

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

interface Preference {
  key: string;
  type: string;
  default: boolean;
  value: boolean;
  label: string;
  labelKey: string;
  description?: string;
}

const read = (res: { json: () => unknown }) =>
  (res.json() as { preferences: Preference[] }).preferences;

const byKey = (list: Preference[], key: string) => list.find((p) => p.key === key)!;

/** The per-field map a 422 carries, localised by the error handler (M27 T27.4). */
const fieldsOf = (res: { json: () => unknown }) =>
  (res.json() as { error: { details: { fields: Record<string, string> } } }).error.details.fields;

const get = (cookie?: string) =>
  app.inject({
    method: "GET",
    url: "/me/preferences",
    ...(cookie ? { headers: { cookie } } : {}),
  });

const patch = (cookie: string, payload: Record<string, unknown>, locale?: string) =>
  app.inject({
    method: "PATCH",
    url: locale ? `/me/preferences?locale=${locale}` : "/me/preferences",
    headers: { cookie },
    payload,
  });

describe("a preference is declared, not invented (AC1)", () => {
  it("refuses an unregistered key, and names the key it refused", async () => {
    const user = await asUser(app);

    const res = await patch(user.cookie, { "notifications.whatever_i_like": false });

    expect(res.statusCode).toBe(422);
    // Naming the key matters: a client with five switches on screen cannot act
    // on "some preferences could not be saved". The VALUE is localised by the
    // error handler (M27 T27.4), so the assertion is on the resolved sentence
    // rather than on the key that produced it.
    expect(fieldsOf(res)["notifications.whatever_i_like"]).toBe("There is no such preference.");
    // And nothing was written — a refusal that half-applied would be worse than
    // one that applied nothing.
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.preferences).toBeNull();
  });

  it("refuses a value of the wrong shape, separately from an unknown key", async () => {
    const user = await asUser(app);
    const known = preferenceDefinitions[0]!.key;

    const res = await patch(user.cookie, { [known]: "yes please" });

    expect(res.statusCode).toBe(422);
    expect(fieldsOf(res)[known]).toBe("That preference is a yes-or-no answer.");
  });

  it("reports every offending key at once, not just the first", async () => {
    const user = await asUser(app);
    const known = preferenceDefinitions[0]!.key;

    const res = await patch(user.cookie, { "nope.not_a_thing": true, [known]: 7 });

    const fields = fieldsOf(res);
    // A one-at-a-time validator turns a five-switch form into five round trips.
    expect(Object.keys(fields).sort()).toEqual([known, "nope.not_a_thing"].sort());
  });

  it("accepts a registered key, so the refusals above are the REGISTRY", async () => {
    const user = await asUser(app);
    const known = preferenceDefinitions[0]!.key;

    const res = await patch(user.cookie, { [known]: false });

    expect(res.statusCode).toBe(200);
    expect(byKey(read(res), known).value).toBe(false);
    // Round-tripped, not merely echoed.
    expect(byKey(read(await get(user.cookie)), known).value).toBe(false);
  });
});

describe("an unset preference reads as its declared default (AC3)", () => {
  it("describes every preference for an account that has answered nothing", async () => {
    const user = await asUser(app);

    const list = read(await get(user.cookie));

    expect(list.map((p) => p.key).sort()).toEqual(preferenceDefinitions.map((d) => d.key).sort());
    for (const definition of preferenceDefinitions) {
      expect(byKey(list, definition.key).value).toBe(definition.default);
      expect(byKey(list, definition.key).default).toBe(definition.default);
    }
    // Nothing was written to get there — a read that materialised defaults
    // would freeze today's default into every account that has never been asked.
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).preferences,
    ).toBeNull();
  });

  it("stores only what the person actually answered", async () => {
    const user = await asUser(app);
    const [first, second] = preferenceDefinitions as [
      (typeof preferenceDefinitions)[number],
      (typeof preferenceDefinitions)[number],
    ];

    await patch(user.cookie, { [first.key]: false });

    const stored = (await prisma.user.findUniqueOrThrow({ where: { id: user.id } }))
      .preferences as Record<string, unknown>;
    expect(stored).toEqual({ [first.key]: false });
    // The one they did not answer is still an unanswered question, and still
    // reads as the default.
    expect(byKey(read(await get(user.cookie)), second.key).value).toBe(second.default);
  });

  it("merges rather than replaces — a second write leaves the first alone", async () => {
    const user = await asUser(app);
    const [first, second] = preferenceDefinitions as [
      (typeof preferenceDefinitions)[number],
      (typeof preferenceDefinitions)[number],
    ];

    await patch(user.cookie, { [first.key]: false });
    const res = await patch(user.cookie, { [second.key]: false });

    expect(byKey(read(res), first.key).value).toBe(false);
    expect(byKey(read(res), second.key).value).toBe(false);
  });
});

describe("the preferences are the caller's, and only the caller's (AC4)", () => {
  it("refuses an unauthenticated read and write", async () => {
    expect((await get(asGuest().cookie)).statusCode).toBe(401);
    const res = await app.inject({
      method: "PATCH",
      url: "/me/preferences",
      payload: { "notifications.order_updates": false },
    });
    expect(res.statusCode).toBe(401);
  });

  it("never returns another account's answers, and never writes them", async () => {
    const [me, them] = [await asUser(app), await asUser(app)];
    const known = preferenceDefinitions[0]!.key;
    await patch(them.cookie, { [known]: false });

    // Mine still reads as the default — there is no id in the route to get
    // wrong, and this is what proves the route has no other door.
    expect(byKey(read(await get(me.cookie)), known).value).toBe(true);

    await patch(me.cookie, { [known]: true });
    const theirs = (await prisma.user.findUniqueOrThrow({ where: { id: them.id } }))
      .preferences as Record<string, unknown>;
    expect(theirs[known]).toBe(false);
  });
});

describe("a retired preference stops applying (AC5)", () => {
  it("ignores a stored value the registry no longer declares", async () => {
    const user = await asUser(app);
    const known = preferenceDefinitions[0]!.key;
    // The state a retirement leaves behind: a real answer to a question the
    // product stopped asking. Nothing migrates these rows.
    await prisma.user.update({
      where: { id: user.id },
      data: { preferences: { [known]: false, "notifications.retired_last_year": false } },
    });

    const list = read(await get(user.cookie));

    expect(list.map((p) => p.key)).not.toContain("notifications.retired_last_year");
    expect(byKey(list, known).value).toBe(false);
  });

  it("does not carry the orphan forward through an unrelated write", async () => {
    const user = await asUser(app);
    const known = preferenceDefinitions[0]!.key;
    await prisma.user.update({
      where: { id: user.id },
      data: { preferences: { "notifications.retired_last_year": false } },
    });

    await patch(user.cookie, { [known]: false });

    const stored = (await prisma.user.findUniqueOrThrow({ where: { id: user.id } }))
      .preferences as Record<string, unknown>;
    // Projected on the way out AND pruned on the way in. Either alone would do
    // here; both is the same belt-and-braces the settings resolver keeps for
    // re-classification (#153).
    expect(stored).toEqual({ [known]: false });
  });

  it("survives a bag that is not an object at all", async () => {
    const user = await asUser(app);
    await prisma.user.update({ where: { id: user.id }, data: { preferences: ["nonsense"] } });

    const res = await get(user.cookie);

    expect(res.statusCode).toBe(200);
    expect(read(res).every((p) => p.value === p.default)).toBe(true);
  });
});

describe("the screen describes itself (M27)", () => {
  it("labels every preference in the caller's language, with the key beside it", async () => {
    const user = await asUser(app, { locale: "fa" });

    const list = read(await get(user.cookie));

    for (const preference of list) {
      expect(preference.labelKey.length, preference.key).toBeGreaterThan(0);
      // Resolved, not echoed: a client that shows the key is a client showing
      // `account.preference.order_updates` to a customer.
      expect(preference.label).not.toBe(preference.labelKey);
      expect(preference.type).toBe("boolean");
    }
  });

  it("answers in the locale THIS request negotiated", async () => {
    const user = await asUser(app, { locale: "en" });
    const known = preferenceDefinitions[0]!.key;

    const english = byKey(read(await get(user.cookie)), known).label;
    // A real answer rather than `{}`, which is refused since #1058.
    const persian = byKey(read(await patch(user.cookie, { [known]: true }, "fa")), known).label;

    expect(persian).not.toBe(english);
  });
});

/**
 * ─── The endpoint contract (M30 T30.17) ──────────────────────────────────────
 *
 * The blocks above are organised by M34 T34.6a's acceptance criteria and cover
 * the registry: what may be written, what a retired key does, and that one
 * account cannot read or write another's. None of it is repeated here.
 *
 * These titles carry the em dash because `_meta/conventions.test.ts` reads a
 * file's endpoints out of them — before this block, both endpoints registered
 * as covered by nothing.
 */

describe("GET /me/preferences — the switches, and what they currently say", () => {
  it("S1 200 — every registered preference is described, once", async () => {
    const user = await asUser(app);
    const list = read(await get(user.cookie));

    // Compared against the registry itself rather than a number: a pinned count
    // says nothing about WHICH preference went missing.
    expect(new Set(list.map((p) => p.key))).toEqual(
      new Set(preferenceDefinitions.map((d) => d.key)),
    );
    expect(list.length, "no key is described twice").toBe(new Set(list.map((p) => p.key)).size);
  });

  it("S2 200 — a DIFFERENT input: an account that has answered one of them", async () => {
    const user = await asUser(app);
    const key = preferenceDefinitions[0]!.key;
    await patch(user.cookie, { [key]: false });

    const answered = byKey(read(await get(user.cookie)), key);
    // `default` is what the registry says and `value` is what this person gets.
    // A single field would make an answer indistinguishable from a default.
    expect(answered.value).toBe(false);
    expect(answered.default).toBe(preferenceDefinitions[0]!.default);
  });

  it("S3 401 — no credentials, and a garbage bearer token", async () => {
    expectError(await get(), 401, "UNAUTHORIZED");
    expectError(
      await app.inject({
        method: "GET",
        url: "/me/preferences",
        headers: { authorization: "Bearer not-a-token" },
      }),
      401,
    );
  });

  it("S4 200 — the screen carries no identity", async () => {
    // It is a description of the registry plus this person's answers. An id or
    // an address here would be a second place the account's identity lives.
    const user = await asUser(app);
    const res = await get(user.cookie);
    expectNoPii(res.json());
    expect(res.body).not.toContain(user.email);
    expect(res.body).not.toContain(user.id);
    expect(Object.keys(res.json())).toEqual(["preferences"]);
  });
});

describe("PATCH /me/preferences — answer one or more of them", () => {
  it("S1 422 🔴 — a body mixing a valid answer with an invalid one writes NEITHER", async () => {
    // The request schema is open on purpose (#530 AC9): the registry decides
    // which keys exist, and a second list in a schema would drift. That makes
    // the service the only gate — and a gate that applies the valid half of a
    // refused request is the failure this shape invites. One valid key, one
    // that does not exist.
    const user = await asUser(app);
    const key = preferenceDefinitions[0]!.key;

    const res = await patch(user.cookie, { [key]: false, "notifications.invented": true });

    expect(res.statusCode).toBe(422);
    expect(Object.keys(fieldsOf(res))).toContain("notifications.invented");
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).preferences,
      "the valid half must not be applied by a request that was refused",
    ).toBeNull();
    expect(byKey(read(await get(user.cookie)), key).value).toBe(preferenceDefinitions[0]!.default);
  });

  it("S2 200 round-trip — the answer survives the request that set it", async () => {
    const user = await asUser(app);
    const key = preferenceDefinitions[0]!.key;
    const flipped = !preferenceDefinitions[0]!.default;

    const res = await patch(user.cookie, { [key]: flipped });

    expect(res.statusCode).toBe(200);
    // The write's own answer, the row, and a fresh read all have to agree —
    // an echo that does not match what was stored is the bug this catches.
    expect(byKey(read(res), key).value).toBe(flipped);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).preferences,
    ).toMatchObject({ [key]: flipped });
    expect(byKey(read(await get(user.cookie)), key).value).toBe(flipped);
  });

  it("S3 200 — the response is the whole screen, not the diff", async () => {
    // So a client re-renders from one answer instead of merging two shapes.
    const user = await asUser(app);
    const key = preferenceDefinitions[0]!.key;

    const list = read(await patch(user.cookie, { [key]: false }));
    expect(new Set(list.map((p) => p.key))).toEqual(
      new Set(preferenceDefinitions.map((d) => d.key)),
    );
  });

  it("S4 400 — an empty body is refused, and the row is not touched (#1058)", async () => {
    const user = await asUser(app);
    const before = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    // `{}` answers nothing. It used to be a 200 that still wrote — the column
    // went from null to an empty bag and `updatedAt` moved. Every PATCH body
    // declares `minProperties: 1` now, and `_conformance` enforces it.
    expectValidationError(await patch(user.cookie, {}));
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.preferences).toEqual(before.preferences);
    expect(after.updatedAt).toEqual(before.updatedAt);
  });

  it("S5 401 — no credentials, whatever the body", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: "/me/preferences",
      payload: { "notifications.invented": true },
    });
    const envelope = expectError(res, 401, "UNAUTHORIZED");
    expect(envelope.details?.fields, "the guard runs before the body is looked at").toBeUndefined();
  });
});
