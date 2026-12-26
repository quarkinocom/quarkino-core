import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { removeMember, updateMember } =
  await import("../../src/services/organization/membership-admin.service.js");
const departments = await import("../../src/services/department/department.service.js");
const { unassignDepartedHandler } =
  await import("../../src/services/helpdesk/routing/departed.service.js");

await composeFirstParty();

/**
 * `kernel.membership.changed` (#182 C8), where it is stated and what the
 * helpdesk does with it: written by the transaction that changes a membership
 * or takes a person off a team, ids only, and handled by enqueueing the
 * departed-member sweep for that one person in that one organisation.
 */

const delivery = {
  id: "d1",
  eventKey: "kernel.membership.changed",
  occurredAt: new Date(),
  attempt: 1,
};
const add = (queues.helpdeskQueue as { add: ReturnType<typeof vi.fn> }).add;
const unique = () => Math.random().toString(36).slice(2, 10);

const stated = () =>
  prisma.domainEventOutbox
    .findMany({ where: { eventKey: "kernel.membership.changed" }, orderBy: { occurredAt: "asc" } })
    .then((rows) => rows.map((row) => row.payload));

beforeEach(async () => {
  await resetDatabase();
  add.mockClear();
});

async function world() {
  const org = await prisma.organization.create({ data: { key: `o-${unique()}`, name: "Org" } });
  const role = await prisma.role.create({ data: { key: `r_${unique()}`, name: "R", level: 80 } });
  await prisma.roleCapability.createMany({
    data: ["organizations:manage", "memberships:manage"].map((capability) => ({
      roleId: role.id,
      capability,
    })),
  });
  const admin = await prisma.user.create({
    data: { email: `a-${unique()}@x.test`, role: "ADMIN" },
  });
  await prisma.roleAssignment.create({ data: { userId: admin.id, roleId: role.id } });
  const member = await prisma.user.create({ data: { email: `m-${unique()}@x.test` } });
  await prisma.membership.create({ data: { userId: member.id, organizationId: org.id } });
  await invalidateUser(admin.id);
  await invalidateUser(member.id);
  return { org, admin, member };
}

/** The role is not changed here, so what the actor holds is not asked. */
const by = (id: string) => ({ id, capabilities: new Set<string>() });

describe("kernel.membership.changed", () => {
  it("is stated by a change of status, role or end date, with the change; ids only", async () => {
    const { org, admin, member } = await world();
    await updateMember(org.id, member.id, { status: "SUSPENDED" }, by(admin.id));
    await updateMember(org.id, member.id, { expiresAt: null }, by(admin.id));
    expect(await stated()).toEqual([
      { organizationId: org.id, userId: member.id },
      { organizationId: org.id, userId: member.id },
    ]);
  });

  it("is stated by removing the membership", async () => {
    const { org, admin, member } = await world();
    await removeMember(org.id, member.id, admin.id);
    expect(await stated()).toEqual([{ organizationId: org.id, userId: member.id }]);
  });

  it("is stated by taking somebody off a team, and not by a removal that removed nothing", async () => {
    const { org, member } = await world();
    const team = await prisma.department.create({
      data: { organizationId: org.id, key: "t", name: { en: "T" } },
    });
    await departments.addMember(org.id, team.id, { userId: member.id });
    await departments.removeMember(org.id, team.id, member.id);
    await expect(departments.removeMember(org.id, team.id, member.id)).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(await stated()).toEqual([{ organizationId: org.id, userId: member.id }]);
  });

  it("the helpdesk handles it by enqueueing the sweep for that person in that organisation", async () => {
    await unassignDepartedHandler.handle({ organizationId: "o1", userId: "u1" }, delivery);
    expect(add).toHaveBeenCalledWith(
      "helpdesk.unassign-departed",
      { organizationId: "o1", userId: "u1" },
      expect.objectContaining({ jobId: "departed-o1-u1", removeOnComplete: true }),
    );
  });

  it("a queue that cannot take it throws, so the delivery is retried", async () => {
    add.mockRejectedValueOnce(new Error("redis away"));
    await expect(
      unassignDepartedHandler.handle({ organizationId: "o1", userId: "u1" }, delivery),
    ).rejects.toThrow("redis away");
  });
});
