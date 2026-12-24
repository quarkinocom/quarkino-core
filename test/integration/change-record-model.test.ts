import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { SYSTEM_ACTOR_ID } = await import("../../src/services/history/constants.js");
const { trackedTypes, trackedModels } = await import("../../src/services/history/registry.js");
const { retentionPolicy } = await import("../../src/services/retention/policy.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The change-history TABLE (M37 T37.1a).
 *
 * The guarantees asserted here are the ones the schema is responsible for, not
 * the service: an actor that cannot be null, a batch that groups one save, both
 * identities on an impersonated write, and a record's own history served by an
 * index rather than by a scan. AC1 in particular is a database-level assertion
 * on purpose — a service-level check is a guarantee only for the callers that
 * go through that service.
 */

describe("M37 T37.1a — the ChangeRecord model", () => {
  beforeAll(async () => resetDatabase());
  afterAll(async () => prisma.$disconnect());
  beforeEach(async () => {
    await prisma.changeRecord.deleteMany({});
  });

  const record = (over: Record<string, unknown> = {}) => ({
    batchId: "batch_1",
    targetType: "user",
    targetId: "usr_1",
    actorId: "adm_1",
    actorKind: "ADMIN" as const,
    ...over,
  });

  // ---------------------------------------------------------------------------
  // AC1 — an actor on every row, enforced where it cannot be bypassed.
  // ---------------------------------------------------------------------------

  it("refuses a change record with no actor, at the database level", async () => {
    // Raw SQL rather than the client: the point is that the CONSTRAINT refuses
    // it, so a writer that never went through a service cannot leave a row
    // answering "what" and not "who" — which is exactly what the precedent's
    // actor-less `histories` table did.
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO "change_records" ("id", "batch_id", "target_type", "target_id", "actor_id", "actor_kind")
         VALUES ('cr_null', 'batch_1', 'user', 'usr_1', NULL, 'ADMIN')`,
      ),
    ).rejects.toThrow();
  });

  it("accepts the system sentinel where nothing human is acting", async () => {
    const row = await prisma.changeRecord.create({
      data: record({ actorId: SYSTEM_ACTOR_ID, actorKind: "SYSTEM" }),
    });
    expect(row.actorId).toBe("system");
    expect(row.impersonatorId).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // AC2 — one save is one batch.
  // ---------------------------------------------------------------------------

  it("groups six changed fields into one batch, not six records", async () => {
    const fields = ["firstName", "lastName", "phone", "locale", "username", "status"];
    await prisma.changeRecord.create({
      data: {
        ...record({ batchId: "batch_six" }),
        fields: {
          create: fields.map((field) => ({ field, oldValue: "before", newValue: "after" })),
        },
      },
    });

    const batch = await prisma.changeRecord.findMany({
      where: { batchId: "batch_six" },
      include: { fields: true },
    });
    expect(batch).toHaveLength(1);
    expect(batch[0]!.fields).toHaveLength(6);
  });

  it("cascades a record's fields with it", async () => {
    const row = await prisma.changeRecord.create({
      data: { ...record(), fields: { create: [{ field: "email" }] } },
    });
    await prisma.changeRecord.delete({ where: { id: row.id } });
    expect(await prisma.changeField.count({ where: { changeRecordId: row.id } })).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // AC3 — an impersonated write carries both identities.
  // ---------------------------------------------------------------------------

  it("records both the customer and the operator for an impersonated change", async () => {
    const row = await prisma.changeRecord.create({
      data: record({ actorId: "usr_7", actorKind: "IMPERSONATED", impersonatorId: "adm_9" }),
    });
    // `actorId` stays the person the request resolved as, so the customer's own
    // history reads correctly either way; the operator is who is ANSWERABLE.
    expect(row.actorId).toBe("usr_7");
    expect(row.impersonatorId).toBe("adm_9");
  });

  // ---------------------------------------------------------------------------
  // AC5 — a field may be recorded as changed without its values.
  // ---------------------------------------------------------------------------

  it("distinguishes a withheld value from a value that is genuinely null", async () => {
    const row = await prisma.changeRecord.create({
      data: {
        ...record(),
        fields: {
          create: [
            { field: "passwordHash", valuesRecorded: false },
            { field: "phone", oldValue: null, newValue: "+491234" },
          ],
        },
      },
    });
    const stored = await prisma.changeField.findMany({
      where: { changeRecordId: row.id },
      orderBy: { field: "asc" },
    });
    const withheld = stored.find((f) => f.field === "passwordHash")!;
    const genuinelyNull = stored.find((f) => f.field === "phone")!;
    expect(withheld.valuesRecorded).toBe(false);
    expect(withheld.oldValue).toBeNull();
    // Same two nulls in the columns, two different meanings — which is why the
    // flag exists rather than being inferred.
    expect(genuinelyNull.valuesRecorded).toBe(true);
    expect(genuinelyNull.oldValue).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // AC4 — one record's history is one indexed query.
  // ---------------------------------------------------------------------------

  it("serves one record's history from the index, not a scan", async () => {
    // Enough rows, spread over enough targets, that a sequential scan is the
    // more expensive plan. A query plan asserted against an empty table proves
    // nothing: Postgres scans ten rows whatever indexes exist.
    const rows = Array.from({ length: 4000 }, (_, i) => ({
      batchId: `batch_${i}`,
      targetType: "user",
      targetId: `usr_${i % 500}`,
      actorId: "adm_1",
      actorKind: "ADMIN" as const,
    }));
    await prisma.changeRecord.createMany({ data: rows });
    await prisma.$executeRawUnsafe('ANALYZE "change_records"');

    const plan = (await prisma.$queryRawUnsafe(
      `EXPLAIN SELECT * FROM "change_records"
         WHERE "target_type" = 'user' AND "target_id" = 'usr_3'
         ORDER BY "occurred_at" DESC`,
    )) as { "QUERY PLAN": string }[];
    const text = plan.map((line) => line["QUERY PLAN"]).join("\n");

    expect(text, `the panel's read fell back to a scan:\n${text}`).toContain(
      "change_records_target_type_target_id_occurred_at_idx",
    );
  }, 60_000);

  // ---------------------------------------------------------------------------
  // AC6 — the table is answerable for its own growth.
  // ---------------------------------------------------------------------------

  it("is classified in the retention policy, and retained", () => {
    // The largest table in the system is still retained, which is the
    // constraint the index strategy was designed under (T37.5a).
    expect(retentionPolicy().ChangeRecord?.class).toBe("retained");
    expect(retentionPolicy().ChangeField?.class).toBe("retained");
  });

  it("tracks exactly the models the owner decided on (D37.1), and no more", () => {
    // EIGHT since M48 T48.1b. Both additions past the original six are the kind
    // D37.1 anticipated — "adding a model later is one entry in this file" —
    // and both are records two parties disagree about afterwards.
    //
    // The seventh (M40 T40.1d): a decision on a returned item moves stock and
    // money, and "who decided this and on what grounds" is exactly what a
    // dispute asks. The CLAIM itself is deliberately not tracked; its state
    // moves are the workflow's own record and the judgement lives on the item.
    //
    // The eighth (M48 T48.1b): a subscription. Every transition either starts
    // or stops somebody's access to paid-for content, and two of them do it
    // with no money moving at all — an operator grant and an operator revoke.
    // "Who extended this, and on whose authority" is asked when a member
    // complains they lost access and when an auditor asks why somebody had it.
    //
    // An operator's override of a catalogue message (#20 D14, D-012 C): one
    // sentence every customer reads, so who changed it and to what is asked.
    expect([...trackedTypes()].sort()).toEqual([
      "address",
      "claim_item",
      "entry",
      "message_override",
      "order",
      "role_assignment",
      "role_capability",
      "setting",
      "subscription",
      "user",
    ]);
    // Every tracked model says WHY, and names a capability that gates reading
    // its history — reading an order's is not implied by reading an entry's.
    for (const [key, definition] of Object.entries(trackedModels())) {
      expect(definition.reason.length, `${key} needs a reason`).toBeGreaterThan(40);
      expect(definition.capability, `${key} needs a capability`).toMatch(/^[a-z_]+:[a-z]+$/);
    }
  });
});
