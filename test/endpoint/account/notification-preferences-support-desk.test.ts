import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The support desk's switch, on a person's own preference page (#182 C10).
 *
 * `support_desk` carries the operator's notices (a ticket assigned to them, a
 * requester answering one of theirs). Its events are addressed to accounts, so
 * the ops rule (#153) does not hide it; `shownWithCapability: "helpdesk:work"`
 * does. A customer who saw it would see a switch that silences nothing they
 * receive. The helpdesk module is composed here: without it the group has no
 * events and no page shows it, which would make the first case pass for the
 * wrong reason.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  helpdeskQueue: { add: vi.fn() },
  HELPDESK_NOTIFY_REQUESTER_JOB: "helpdesk.notify-requester",
  HELPDESK_NOTIFY_TEAM_JOB: "helpdesk.notify-team",
  HELPDESK_NOTIFY_CHAT_JOB: "helpdesk.notify-chat",
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { DESK_MODULES, operator, organization } = await import("../../helpers/helpdesk-desk.js");
const { enNotificationPreferences: en } =
  await import("../../../src/i18n/messages/en/notification-preferences.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const URL = "/me/notification-preferences";
const GROUP = "support_desk";

const keysOf = async (cookie: string) => {
  const res = await app.inject({ method: "GET", url: URL, headers: { cookie } });
  expect(res.statusCode).toBe(200);
  return (res.json() as { groups: { key: string }[] }).groups.map((g) => g.key);
};

const patch = (cookie: string, groupKey: string) =>
  app.inject({
    method: "PATCH",
    url: URL,
    headers: { cookie },
    payload: { preferences: [{ groupKey, channelKind: "push", enabled: false }] },
  });

describe("GET /me/notification-preferences — the support desk's switch (#182 C10)", () => {
  it("is not on a customer's page", async () => {
    const me = await asUser(app);
    const keys = await keysOf(me.cookie);
    expect(keys, "the page still lists the customer's own groups").toContain("enquiries");
    expect(keys).not.toContain(GROUP);
  });

  it("is on the page of an operator who holds helpdesk:work in an active membership", async () => {
    const org = await organization();
    const agent = await operator(app, org, ["helpdesk:work"]);
    expect(await keysOf(agent.cookie)).toContain(GROUP);

    const res = await patch(agent.cookie, GROUP);
    expect(res.statusCode).toBe(200);
    expect(
      await prisma.notificationPreference.count({ where: { userId: agent.id, groupKey: GROUP } }),
    ).toBe(1);
  });

  it("is read from the membership, and leaves the page when that membership is suspended", async () => {
    const org = await organization();
    const agent = await operator(app, org, ["helpdesk:work"]);
    // The minted operator also holds the role globally, which acting at the
    // root would read; without it the membership is the only standing left.
    await prisma.roleAssignment.deleteMany({ where: { userId: agent.id } });
    await invalidateUser(agent.id);
    expect(await keysOf(agent.cookie), "the membership alone shows it").toContain(GROUP);

    await prisma.membership.updateMany({
      where: { userId: agent.id, organizationId: org.id },
      data: { status: "SUSPENDED" },
    });
    await invalidateUser(agent.id);
    expect(await keysOf(agent.cookie)).not.toContain(GROUP);
  });
});

describe("PATCH /me/notification-preferences — the support desk's switch (#182 C10)", () => {
  it("refuses a customer's switch as the service refuses a group it does not know", async () => {
    const me = await asUser(app);
    const res = await patch(me.cookie, GROUP);
    expect(res.statusCode).toBe(422);
    const fields = (res.json() as { error: { details: { fields: Record<string, string> } } }).error
      .details.fields;
    expect(fields).toEqual({
      "preferences.0.groupKey": en["notification.preference_unknown_group"],
    });
    expect(await prisma.notificationPreference.count({ where: { userId: me.id } })).toBe(0);
  });

  it("answers a key in no list earlier, at the schema, whose enum names every group", async () => {
    // Side by side, so the difference is a decision someone made: an invented
    // key is the schema's 400; the hidden group passes the schema (the
    // published enum lists it to everyone) and the service refuses it 422.
    const me = await asUser(app);
    const invented = await patch(me.cookie, "invented");
    const hidden = await patch(me.cookie, GROUP);
    expect([invented.statusCode, hidden.statusCode]).toEqual([400, 422]);
    for (const res of [invented, hidden]) {
      expect(
        Object.keys(
          (res.json() as { error: { details: { fields: Record<string, string> } } }).error.details
            .fields,
        ),
      ).toEqual(["preferences.0.groupKey"]);
    }
  });
});
