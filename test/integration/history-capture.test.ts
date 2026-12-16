import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { captureChange, captureChanges, diffFields } =
  await import("../../src/services/history/capture.js");
const { withRequestContext } = await import("../../src/lib/request-context.js");
const { trackedModels } = await import("../../src/services/history/registry.js");
const { updateUserProfile, setUserStatus } =
  await import("../../src/repositories/user/user.repository.js");
const { createSetting, updateSetting } =
  await import("../../src/repositories/settings/setting.repository.js");
const { PrismaPg } = await import("@prisma/adapter-pg");
const { PrismaClient } = await import("../../src/generated/prisma/client.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Run `work` against a query-logging client and return the SQL it issued, in
 * order, with transaction control removed.
 *
 * `captureChanges` takes its client as a parameter, so the statements can be
 * counted at the source — the real SQL Postgres received, not calls to a
 * particular Prisma delegate. A spy on `createMany` would be blind to a
 * regression that reached for `create` in a loop or dropped to raw SQL; this
 * is not. The app's own singleton is built without query logging, hence the
 * second short-lived client.
 *
 * It lives in this file rather than `test/helpers/` on purpose: one test needs
 * it, and shared test helpers are what several lanes edit at once.
 */
async function countStatements(work: (client: PrismaClientType) => Promise<unknown>) {
  const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
  const logged = new PrismaClient({ adapter, log: [{ emit: "event", level: "query" }] });
  const sql: string[] = [];
  // The `query` event is typed off the log config; the cast keeps that local.
  (logged as unknown as { $on: (e: "query", cb: (p: { query: string }) => void) => void }).$on(
    "query",
    (payload) => sql.push(payload.query),
  );
  try {
    await work(logged as unknown as PrismaClientType);
  } finally {
    await logged.$disconnect();
  }
  // BEGIN/COMMIT/ROLLBACK are the driver's bookkeeping, not statements the
  // capture chose to issue, and counting them would make the assertion depend
  // on how Prisma wraps a write rather than on how many writes there are.
  return sql.filter((q) => !/^\s*(BEGIN|COMMIT|ROLLBACK|DEALLOCATE)/i.test(q));
}
type PrismaClientType = typeof prisma;

/**
 * Capturing a change (M37 T37.1b).
 *
 * The capture is opt-in per model and per field, and every one of these
 * assertions is about something NOT being written as much as about something
 * being written. That is the shape of the risk: this milestone deliberately
 * reverses the audit log's "ids, never values" decision, so the controls that
 * keep the reversal safe are the ones worth testing hardest.
 */

describe("M37 T37.1b — declared tracking and the capture hook", () => {
  beforeAll(async () => resetDatabase());
  afterAll(async () => prisma.$disconnect());
  beforeEach(async () => {
    await prisma.changeRecord.deleteMany({});
  });

  const makeUser = (over: Record<string, unknown> = {}) =>
    prisma.user.create({
      data: {
        email: `capture-${Math.random().toString(36).slice(2)}@example.com`,
        firstName: "Ada",
        lastName: "Lovelace",
        ...over,
      },
    });

  const historyOf = (targetId: string) =>
    prisma.changeRecord.findMany({
      where: { targetType: "user", targetId },
      include: { fields: { orderBy: { field: "asc" } } },
      orderBy: { occurredAt: "asc" },
    });

  // ---------------------------------------------------------------------------
  // AC1 — only what actually changed.
  // ---------------------------------------------------------------------------

  it("records only the fields that actually changed", async () => {
    const user = await makeUser();
    await prisma.changeRecord.deleteMany({});

    // `lastName` is written with the value it already had.
    await updateUserProfile(user.id, { firstName: "Grace", lastName: "Lovelace" });

    const [record] = await historyOf(user.id);
    expect(record?.fields.map((f) => f.field)).toEqual(["firstName"]);
  });

  it("writes nothing at all when a tracked model is written with no change", async () => {
    const user = await makeUser();
    await prisma.changeRecord.deleteMany({});

    await updateUserProfile(user.id, { firstName: "Ada" });

    // Not "a record with no fields" — no record. A row saying "something
    // happened" without saying what is the noise this design exists to avoid.
    expect(await historyOf(user.id)).toEqual([]);
  });

  // ---------------------------------------------------------------------------
  // AC2 — tracking is opt-in.
  // ---------------------------------------------------------------------------

  it("writes nothing for a model that is not tracked", async () => {
    await prisma.changeRecord.deleteMany({});
    // `Coupon` is not in the registry, and the capture refuses it by name
    // rather than by the caller remembering not to ask.
    await captureChange(prisma, "coupon", {
      before: { id: "c1", code: "OLD" },
      after: { id: "c1", code: "NEW" },
    });
    expect(await prisma.changeRecord.count()).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // AC3 — one request is one batch.
  // ---------------------------------------------------------------------------

  it("gives every change in one request the same batch", async () => {
    const user = await makeUser();
    await prisma.changeRecord.deleteMany({});

    await withRequestContext({ actor: { id: "adm_1", kind: "ADMIN" } }, async () => {
      await updateUserProfile(user.id, { firstName: "Grace" });
      await setUserStatus(user.id, "DISABLED");
      await createSetting("m37_batch_probe", {
        group: "general",
        label: "Probe",
        type: "TEXT",
        value: "one",
      });
    });

    const batches = new Set((await prisma.changeRecord.findMany({})).map((r) => r.batchId));
    // Three writes, two models, three repositories — one batch, or the history
    // reads as three unrelated events.
    expect(batches.size).toBe(1);
  });

  it("does not share a batch between two separate requests", async () => {
    const user = await makeUser();
    await prisma.changeRecord.deleteMany({});

    await withRequestContext({ actor: { id: "adm_1", kind: "ADMIN" } }, () =>
      updateUserProfile(user.id, { firstName: "Grace" }),
    );
    await withRequestContext({ actor: { id: "adm_1", kind: "ADMIN" } }, () =>
      updateUserProfile(user.id, { firstName: "Hedy" }),
    );

    const batches = new Set((await historyOf(user.id)).map((r) => r.batchId));
    expect(batches.size).toBe(2);
  });

  // ---------------------------------------------------------------------------
  // AC4 — an excluded field's value is never written. One negative per entry.
  //
  // The failure this guards is specific and bad: a history that records a
  // password-hash change INCLUDING the hash is a second copy of the most
  // dangerous column in the database, in a table with a different read gate.
  // ---------------------------------------------------------------------------

  describe("an excluded column's value never reaches a history row (AC4)", () => {
    for (const [column, reason] of Object.entries(trackedModels().user.excluded)) {
      it(`never records user.${column} — ${reason.slice(0, 60)}…`, () => {
        const secret = `SECRET-VALUE-FOR-${column}`;
        const captured = diffFields(
          "user",
          { id: "u1", [column]: "before" },
          { id: "u1", [column]: secret },
        );
        expect(captured.map((f) => f.field)).not.toContain(column);
        expect(JSON.stringify(captured)).not.toContain(secret);
      });
    }

    it("keeps the value out even if the column is added to the tracked map by mistake", async () => {
      // `excluded` wins over `fields`, so the mistake is inert rather than a
      // disclosure. Asserted through the real write path, not just the differ.
      const user = await makeUser();
      await prisma.changeRecord.deleteMany({});
      await prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: "argon2-hash-value" },
      });
      await captureChange(prisma, "user", {
        before: { id: user.id, passwordHash: null },
        after: { id: user.id, passwordHash: "argon2-hash-value" },
      });
      const rows = await prisma.changeField.findMany({});
      expect(JSON.stringify(rows)).not.toContain("argon2-hash-value");
    });
  });

  // ---------------------------------------------------------------------------
  // AC5 — no actor in context means the system, never null.
  // ---------------------------------------------------------------------------

  it("attributes a change made outside any request to the system sentinel", async () => {
    const user = await makeUser();
    await prisma.changeRecord.deleteMany({});

    // No `withRequestContext` — this is what a worker, a sweep or a seed looks
    // like. `actor_id` is NOT NULL, so the sentinel is the only thing between a
    // background job and a failed insert.
    await setUserStatus(user.id, "DISABLED");

    const [record] = await historyOf(user.id);
    expect(record?.actorId).toBe("system");
    expect(record?.actorKind).toBe("SYSTEM");
  });

  it("carries both identities when the change is made under impersonation", async () => {
    const user = await makeUser();
    await prisma.changeRecord.deleteMany({});

    await withRequestContext(
      { actor: { id: user.id, kind: "IMPERSONATED" }, impersonatorId: "adm_42" },
      () => updateUserProfile(user.id, { firstName: "Grace" }),
    );

    const [record] = await historyOf(user.id);
    expect(record?.actorId).toBe(user.id);
    expect(record?.actorKind).toBe("IMPERSONATED");
    expect(record?.impersonatorId).toBe("adm_42");
  });

  // ---------------------------------------------------------------------------
  // Sensitivity: a personal column is recorded as changed, without its values.
  // ---------------------------------------------------------------------------

  it("records that a personal field changed without recording what it was", async () => {
    const user = await makeUser({ phone: "+49111" });
    await prisma.changeRecord.deleteMany({});

    await updateUserProfile(user.id, { phone: "+49222" });

    const [record] = await historyOf(user.id);
    const phone = record?.fields.find((f) => f.field === "phone");
    expect(phone?.valuesRecorded).toBe(false);
    expect(phone?.oldValue).toBeNull();
    expect(phone?.newValue).toBeNull();
    // And nothing anywhere in the history holds the number.
    expect(JSON.stringify(await prisma.changeField.findMany({}))).not.toContain("+49222");
  });

  it("records the values of a field that is not personal", async () => {
    const setting = await createSetting("m37_value_probe", {
      group: "general",
      label: "Probe",
      type: "TEXT",
      value: "before",
    });
    await prisma.changeRecord.deleteMany({});

    await updateSetting(setting.key, { value: "after" });

    const [record] = await prisma.changeRecord.findMany({
      where: { targetType: "setting", targetId: setting.key },
      include: { fields: true },
    });
    const value = record?.fields.find((f) => f.field === "value");
    // The whole point of tracking settings: the audit log already recorded THAT
    // a setting changed, and could not say what it used to be.
    expect(value?.valuesRecorded).toBe(true);
    // A JSON column deserialises before it is rendered, so a string setting
    // stores `before` rather than `"before"` — greppable, and comparable to
    // what an operator typed.
    expect(value?.oldValue).toBe("before");
    expect(value?.newValue).toBe("after");
  });

  // ---------------------------------------------------------------------------
  // AC6 — a bulk action writes its history in a fixed number of statements.
  // Counted, not timed (#663).
  // ---------------------------------------------------------------------------

  it("writes history for 500 rows in two statements, whatever the row count", async () => {
    await prisma.changeRecord.deleteMany({});
    const capture = (rows: number) =>
      countStatements((client) =>
        captureChanges(
          client,
          "user",
          Array.from({ length: rows }, (_, i) => ({
            before: { id: `bulk_${i}`, status: "ACTIVE" },
            after: { id: `bulk_${i}`, status: "DISABLED" },
          })),
        ),
      );

    const many = await capture(500);
    expect(await prisma.changeRecord.count()).toBe(500);
    expect(await prisma.changeField.count()).toBe(500);

    // The promise T37.1b actually makes is that the write is batched: two
    // INSERTs, one per table, however many rows are in the bulk action. A
    // per-row create would be a thousand round trips.
    expect(many, `500-row capture issued:\n${many.join("\n")}`).toHaveLength(2);
    expect(many.every((sql) => sql.startsWith("INSERT INTO"))).toBe(true);

    // The invariant stated as an invariant: the statement count does not move
    // with the row count. This is what the wall-clock budget was standing in
    // for, and it says it without measuring the machine — 500 rows took 5451 ms
    // on a loaded CI runner and 105 ms locally on the same commit, a 52×
    // spread that no threshold survives. Worse, the old 3000 ms budget passed
    // for the wrong reason on a quiet box: at 105 ms a 500-statement version
    // had ~28× of headroom before the clock noticed, so the guard reported
    // green on exactly the regression it existed to catch.
    await prisma.changeRecord.deleteMany({});
    const few = await capture(5);
    expect(few).toHaveLength(many.length);
  }, 30_000);

  it("shares one batch across a whole bulk action", async () => {
    await prisma.changeRecord.deleteMany({});
    await withRequestContext({ actor: { id: "adm_1", kind: "ADMIN" } }, () =>
      captureChanges(
        prisma,
        "user",
        Array.from({ length: 20 }, (_, i) => ({
          before: { id: `b_${i}`, status: "ACTIVE" },
          after: { id: `b_${i}`, status: "DISABLED" },
        })),
      ),
    );
    const batches = new Set((await prisma.changeRecord.findMany({})).map((r) => r.batchId));
    expect(batches.size).toBe(1);
  });
});
