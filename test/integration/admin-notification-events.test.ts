import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import { NOTIFICATION_GROUPS } from "../../src/services/notifications/events/groups.js";
import type { FastifyInstance } from "fastify";
import { firstPartyI18n } from "../helpers/composition.js";

// What the core ships: the first-party units' messages (M76 D76.4).
const { messages: firstPartyMessages } = await firstPartyI18n();

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

// `send` is typed to the real `NotificationProvider.send(config, message)`.
// Declared with no parameters, vitest recorded its calls as the empty tuple `[]`
// and reading the message argument was unwriteable (#543).
const providerMock = vi.hoisted(() => ({
  send: vi.fn<(config: unknown, message: unknown) => Promise<void>>(),
  verify: vi.fn(),
}));
vi.mock("../../src/services/notifications/providers/registry.js", () => {
  // The plugin the engine drives. Since M41 T41.1b a provider declares its kind,
  // its render contract, its config schema and its limits as well as `send`, and
  // the admin surface reads all four — so the fake declares them too rather than
  // standing in for the half the old contract had.
  const provider = {
    type: "EMAIL_SMTP",
    kind: "email",
    renderContract: "email",
    configFields: [
      { name: "host", labelKey: "notification.config.smtp_host", type: "string", required: true },
      { name: "port", labelKey: "notification.config.smtp_port", type: "number", required: true },
      { name: "user", labelKey: "notification.config.smtp_user", type: "string", required: true },
      {
        name: "password",
        labelKey: "notification.config.smtp_password",
        type: "string",
        required: true,
        secret: true,
      },
      {
        name: "fromEmail",
        labelKey: "notification.config.smtp_from_email",
        type: "string",
        required: true,
      },
      {
        name: "fromName",
        labelKey: "notification.config.smtp_from_name",
        type: "string",
        required: false,
      },
      {
        name: "replyTo",
        labelKey: "notification.config.smtp_reply_to",
        type: "string",
        required: false,
      },
    ],
    limits: { maxAttempts: 3, ratePerWindow: 600, windowSeconds: 60 },
    ...providerMock,
  };
  return {
    resolveProvider: () => provider,
    findProvider: (type: string) => (type === "EMAIL_SMTP" ? provider : undefined),
    typesOfKind: (kind: string) => (kind === "email" ? ["EMAIL_SMTP"] : []),
    kindForType: () => "email",
    registeredProviders: () => [provider],
    assertEveryChannelTypeHasAProvider: () => undefined,
  };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");

async function seedDefaultChannel() {
  return prisma.notificationChannel.create({
    data: {
      name: "Default SMTP",
      type: "EMAIL_SMTP",
      isDefault: true,
      isActive: true,
      config: {
        host: "smtp.test",
        port: 587,
        user: "u",
        password: encryptSecret("p"),
        fromEmail: "x@y.co",
      },
    },
  });
}

describe("admin notification events (M11 T11.2)", () => {
  let app: FastifyInstance;
  let adminCookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    providerMock.send.mockClear();
    await syncNotificationEvents(prisma);
    const admin = await prisma.user.create({
      data: { email: "sa@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });

  it("returns events GROUPED, with each group's localised label (#344 AC3)", async () => {
    // The page unit is the GROUP since M51 T51.1b, so this walks pages of
    // groups rather than of events. The old assertion — `total === events.length`
    // — is kept in its new unit, because it is the pagination contract (#531)
    // and not a count of anything in particular: `total` is the number of
    // matching rows across all pages, in whatever unit the page is in.
    type Group = {
      key: string;
      label: string;
      description: string;
      mandatory: boolean;
      marketing: boolean;
      digestWindowMinutes: number | null;
      events: Array<{ key: string; group: string; variables: string[]; channels: unknown[] }>;
    };
    const groups: Group[] = [];
    let total: number;
    for (let page = 1; ; page += 1) {
      const res = await app.inject({
        method: "GET",
        url: `/admin/notifications/events?page=${page}&pageSize=100`,
        headers: H(),
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { groups: Group[]; total: number; page: number; pageSize: number };
      expect(body.page).toBe(page);
      expect(body.pageSize).toBe(100);
      total = body.total;
      groups.push(...body.groups);
      if (body.groups.length === 0 || groups.length >= total) break;
    }
    expect(groups).toHaveLength(total!);

    // Every group carries the resolved label OF ITS OWN declaration.
    //
    // "Not a message key" was the first version of this assertion and it was
    // worthless: a sabotage that labelled every group with the FIRST group's
    // label passed it, because a wrong label is still a resolved label. Compare
    // against the catalogue entry the group declares and the mapper has to get
    // the pairing right, which is the actual property — a screen that groups by
    // one thing and labels by another is worse than an ungrouped list.
    for (const group of groups) {
      const declared = NOTIFICATION_GROUPS[group.key as keyof typeof NOTIFICATION_GROUPS];
      expect(group.label, `${group.key} label`).toBe(firstPartyMessages("en")[declared.labelKey]);
      expect(group.description, `${group.key} description`).toBe(
        firstPartyMessages("en")[declared.descriptionKey],
      );
    }
    // And no two groups share a label, so a future mapper cannot satisfy the
    // above by collapsing the vocabulary.
    const labels = groups.map((g) => g.label);
    expect(new Set(labels).size).toBe(labels.length);

    // The classification travels with the group, so a client never has to know
    // which events are mandatory in order to render the switch.
    const security = groups.find((g) => g.key === "account_security");
    expect(security?.mandatory).toBe(true);
    expect(groups.find((g) => g.key === "order_lifecycle")?.mandatory).toBe(false);
    expect(groups.find((g) => g.key === "order_lifecycle")?.digestWindowMinutes).toBe(60);

    // Every event still arrives, and each names its own group.
    const events = groups.flatMap((g) => g.events.map((e) => ({ ...e, from: g.key })));
    const conf = events.find((e) => e.key === "order.confirmation");
    expect(conf?.variables).toEqual(expect.arrayContaining(["orderNumber", "formattedTotal"]));
    expect(conf?.channels.length).toBeGreaterThan(0);
    // The event's own `group` and the group it was filed under are the same
    // answer read two ways; asserting both is what catches a mapper that groups
    // by one thing and labels by another.
    expect(conf?.group).toBe("order_lifecycle");
    expect(conf?.from).toBe("order_lifecycle");

    // No event is filed twice, and none is missing: the grouping is a partition
    // of the registry, which is the property that makes the screen trustworthy.
    const keys = events.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBeGreaterThanOrEqual(101);
  });

  it("answers in the caller's locale, and falls back rather than failing (#344 AC3)", async () => {
    const fa = await app.inject({
      method: "GET",
      url: "/admin/notifications/events?pageSize=100",
      headers: { ...H(), "accept-language": "fa" },
    });
    expect(fa.statusCode).toBe(200);
    const faGroups = (fa.json() as { groups: Array<{ key: string; label: string }> }).groups;
    const en = await app.inject({
      method: "GET",
      url: "/admin/notifications/events?pageSize=100",
      headers: { ...H(), "accept-language": "en" },
    });
    const enGroups = (en.json() as { groups: Array<{ key: string; label: string }> }).groups;

    const faLabel = faGroups.find((g) => g.key === "account_security")?.label;
    const enLabel = enGroups.find((g) => g.key === "account_security")?.label;
    expect(faLabel).toBeTruthy();
    expect(enLabel).toBeTruthy();
    expect(faLabel).not.toBe(enLabel);
  });

  it("toggling an event off makes notify() a no-op", async () => {
    await seedDefaultChannel();
    const { notify } = await import("../../src/services/notifications/notify.js");

    const off = await app.inject({
      method: "PATCH",
      url: "/admin/notifications/events/order.confirmation",
      headers: H(),
      payload: { isEnabled: false },
    });
    expect(off.json().isEnabled).toBe(false);

    await notify(
      "order.confirmation",
      { orderNumber: "X", formattedTotal: "€1" },
      { user: "a@b.co" },
    );
    expect(await prisma.notificationDelivery.count()).toBe(0);
  });

  it("binds a channel to a config; a bad/incompatible config is 400", async () => {
    const channel = await seedDefaultChannel();
    const ok = await app.inject({
      method: "PATCH",
      url: "/admin/notifications/events/order.confirmation/channels/email",
      headers: H(),
      payload: { audience: "USER", channelId: channel.id, isEnabled: true },
    });
    expect(ok.statusCode).toBe(200);
    // The event has a route per channel, so the row read back names the one that was bound.
    const row = await prisma.notificationEventChannel.findFirst({
      where: { eventKey: "order.confirmation", audience: "USER", channelKind: "email" },
    });
    expect(row?.channelId).toBe(channel.id);

    const bad = await app.inject({
      method: "PATCH",
      url: "/admin/notifications/events/order.confirmation/channels/email",
      headers: H(),
      payload: { audience: "USER", channelId: "ckdoesnotexist000000000000" },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("404s an unknown event and 404s an audience with no route", async () => {
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/admin/notifications/events/nope.unknown",
          headers: H(),
          payload: { isEnabled: false },
        })
      ).statusCode,
    ).toBe(404);
    // order.confirmation is USER-audience only → no ADMIN route.
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/admin/notifications/events/order.confirmation/channels/email",
          headers: H(),
          payload: { audience: "ADMIN", isEnabled: true },
        })
      ).statusCode,
    ).toBe(404);
  });

  it("test-send delivers to the acting admin", async () => {
    await seedDefaultChannel();
    const res = await app.inject({
      method: "POST",
      url: "/admin/notifications/events/order.confirmation/test",
      headers: H(),
    });
    expect(res.json()).toEqual({ ok: true, blockedBy: null });
    expect(providerMock.send).toHaveBeenCalledOnce();
    expect(providerMock.send.mock.calls[0]![1]).toMatchObject({ to: "sa@x.com" });
  });

  it("🔴 a route for BOTH is found by its own name, by USER and by ADMIN", async () => {
    await seedDefaultChannel();
    await prisma.notificationEventChannel.updateMany({
      where: { eventKey: "order.confirmation", channelKind: "email", audience: "USER" },
      data: { audience: "BOTH" },
    });
    await prisma.notificationTemplate.updateMany({
      where: { eventKey: "order.confirmation", channelKind: "email", audience: "USER" },
      data: { audience: "BOTH" },
    });
    for (const audience of ["BOTH", "USER", "ADMIN"]) {
      const res = await app.inject({
        method: "POST",
        url: "/admin/notifications/events/order.confirmation/test",
        headers: H(),
        payload: { channelKind: "email", audience },
      });
      expect(res.json(), audience).toEqual({ ok: true, blockedBy: null });
    }
  });

  it("guards the surface: 401 without a token, 403 for a non-notifications admin", async () => {
    expect(
      (await app.inject({ method: "GET", url: "/admin/notifications/events" })).statusCode,
    ).toBe(401);
    const editor = await prisma.user.create({
      data: { email: "ed@x.com", role: "ADMIN" },
    });
    await giveSystemRole(editor.id, "editor");
    const res = await app.inject({
      method: "GET",
      url: "/admin/notifications/events",
      headers: { cookie: `access_token=${app.jwt.sign({ userId: editor.id })}` },
    });
    expect(res.statusCode).toBe(403);
  });
});
