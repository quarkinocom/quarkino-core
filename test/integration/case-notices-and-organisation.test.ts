import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who a case belongs to and who is told when it moves (F-253, F-254).
 * `notify` is a double at the module boundary: what is asserted is the call
 * and its dedupe key, which is what decides whether a message is sent.
 */
const mockNotify = vi.hoisted(() => ({ notify: vi.fn(async (..._call: unknown[]) => ({})) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);
vi.mock("../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { caseFixture, CASE_FIXTURE } = await import("../fixtures/cases.js");
const { createCaseForUser, submitCaseForUser } =
  await import("../../src/services/case/case.service.js");
const { changeCaseStatus, listCasesForAdminView } =
  await import("../../src/services/case/case-admin.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

const REACH = { organizationId: ROOT_ORGANIZATION_ID, orgScope: "all_orgs" as const };

async function customer() {
  return prisma.user.create({
    data: { email: `c-${Math.random()}@example.test`, role: "CUSTOMER", firstName: "Ada" },
  });
}

async function openCase(userId: string, slug: string = CASE_FIXTURE.service) {
  const created = await createCaseForUser(
    { id: userId },
    { type: CASE_FIXTURE.type, slug, data: { ...CASE_FIXTURE.answers } },
  );
  return created.id;
}

/** The dedupe keys of the notify calls for one event, in order. */
const keysOf = (event: string) =>
  mockNotify.notify.mock.calls
    .filter((call) => call[0] === event)
    .map((call) => (call[2] as { dedupeKey?: string }).dedupeKey);

beforeEach(async () => {
  await resetDatabase();
  mockNotify.notify.mockClear();
  await caseFixture();
});

describe("the notices of a case that goes round twice (F-254)", () => {
  it("🔴 F-254: a second question to the owner is a notice of its own", async () => {
    const owner = await customer();
    const officer = await customer();
    const id = await openCase(owner.id);
    await submitCaseForUser({ id: owner.id }, id);
    const actor = { id: officer.id, reach: REACH };

    await changeCaseStatus(actor, id, { status: "under_review" });
    await changeCaseStatus(actor, id, { status: "needs_info", note: "A photo, please" });
    await submitCaseForUser({ id: owner.id }, id);
    await changeCaseStatus(actor, id, { status: "needs_info", note: "And the receipt" });

    // Three moves, three different keys: none is swallowed by an earlier one.
    const moves = keysOf("case.status_changed");
    expect(moves).toHaveLength(3);
    expect(new Set(moves).size).toBe(3);
  });

  it("🔴 F-254: a resubmission tells the owner and the officers again", async () => {
    const owner = await customer();
    const officer = await customer();
    const id = await openCase(owner.id);
    await submitCaseForUser({ id: owner.id }, id);
    const actor = { id: officer.id, reach: REACH };
    await changeCaseStatus(actor, id, { status: "under_review" });
    await changeCaseStatus(actor, id, { status: "needs_info" });
    await submitCaseForUser({ id: owner.id }, id);

    const own = keysOf("case.submitted");
    const ops = keysOf("case.submitted.ops");
    expect(own).toHaveLength(2);
    expect(ops).toHaveLength(2);
    expect(new Set(own).size).toBe(2);
    expect(new Set(ops).size).toBe(2);
  });
});

describe("a case's organisation (F-253)", () => {
  it("🔴 F-253: takes the organisation of the entry it is about, and is listed for that organisation's officers", async () => {
    const orgB = await prisma.organization.create({ data: { key: "org-b", name: "Org B" } });
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: CASE_FIXTURE.type } });
    await prisma.entry.create({
      data: {
        organizationId: orgB.id,
        contentTypeId: type.id,
        title: "Repair B",
        slug: "repair-b",
        urlEncode: "repair-b",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
      },
    });
    const owner = await customer();
    const idB = await openCase(owner.id, "repair-b");
    const idRoot = await openCase(owner.id);

    expect((await prisma.case.findUniqueOrThrow({ where: { id: idB } })).organizationId).toBe(
      orgB.id,
    );
    expect((await prisma.case.findUniqueOrThrow({ where: { id: idRoot } })).organizationId).toBe(
      ROOT_ORGANIZATION_ID,
    );

    const listed = async (organizationId: string) =>
      (await listCasesForAdminView({ organizationId })).items.map((item) => item.id);
    expect(await listed(orgB.id)).toEqual([idB]);
    expect(await listed(ROOT_ORGANIZATION_ID)).toEqual([idRoot]);
  });
});
