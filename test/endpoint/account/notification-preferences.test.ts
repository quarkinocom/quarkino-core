import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A person's own notification preferences (M51 T51.2b, #341) — bundle T30.135.
 *
 * The scenario class is A CLOSED VOCABULARY OVER SOMEBODY'S OWN ROWS. The group
 * keys and channel kinds come from code registries and never from the request,
 * so most of what follows is about what the table is NOT allowed to become: a
 * store for switches nothing reads, a way to suppress a security alert, and a
 * screen whose defaults write themselves over an answer somebody gave.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser, asGuest } = await import("../../helpers/actors.js");
const { NOTIFICATION_GROUPS } =
  await import("../../../src/services/notifications/events/groups.js");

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

interface ChannelPref {
  channelKind: string;
  enabled: boolean;
  cadence: string;
  isDefault: boolean;
}
interface GroupPref {
  key: string;
  label: string;
  description: string;
  mandatory: boolean;
  mandatoryReason: string | null;
  marketing: boolean;
  consent: string | null;
  digestWindowMinutes: number | null;
  channels: ChannelPref[];
}

const URL = "/me/notification-preferences";

const get = (cookie?: string) =>
  app.inject({ method: "GET", url: URL, headers: cookie ? { cookie } : {} });

const patch = (body: object, cookie?: string) =>
  app.inject({ method: "PATCH", url: URL, headers: cookie ? { cookie } : {}, payload: body });

const groups = (res: { json: () => unknown }) => (res.json() as { groups: GroupPref[] }).groups;
const group = (list: GroupPref[], key: string) => list.find((g) => g.key === key)!;

const fieldsOf = (res: { json: () => unknown }) =>
  (res.json() as { error: { details: { fields: Record<string, string> } } }).error.details.fields;

describe("GET /me/notification-preferences — reading what reaches me", () => {
  it("returns every non-operator group with its channels, at their defaults", async () => {
    const me = await asUser(app);
    const res = await get(me.cookie);
    expect(res.statusCode).toBe(200);
    const list = groups(res);

    expect(list.length).toBeGreaterThan(5);
    for (const g of list) {
      expect(g.channels.length, `${g.key} offers no channel`).toBeGreaterThan(0);
      for (const channel of g.channels) {
        // Nothing is stored yet, so every switch is the declared default and
        // says so — a client must be able to show "not set" rather than imply a
        // decision nobody made.
        expect(channel.isDefault, `${g.key}/${channel.channelKind}`).toBe(true);
      }
    }
  });

  it("🔴 AC 1 — there is nothing on either endpoint that names a person", async () => {
    const mine = await asUser(app);
    const theirs = await asUser(app);
    await patch(
      { preferences: [{ groupKey: "order_lifecycle", channelKind: "email", enabled: false }] },
      theirs.cookie,
    );

    // Structural first. Neither route carries a path parameter, so there is no
    // ownership check to forget — the strongest form of AC 1 is an absence,
    // not a guard that could be got wrong.
    const registered = app
      .printRoutes({ commonPrefix: false })
      .split("\n")
      .filter((line) => line.includes("notification-preferences"));
    expect(registered.length).toBeGreaterThan(0);
    for (const line of registered) {
      expect(line, "a path parameter on this surface would be somebody to point at").not.toMatch(
        /:[A-Za-z]/,
      );
    }

    // And behaviourally, from the other direction: naming somebody in the only
    // two places left — a query string and the body — reaches nothing.
    const withQuery = await app.inject({
      method: "GET",
      url: `${URL}?userId=${theirs.id}`,
      headers: { cookie: mine.cookie },
    });
    expect(withQuery.statusCode).toBe(200);
    for (const g of groups(withQuery)) {
      for (const channel of g.channels) {
        // Every switch is still a default: the other person's stored `false`
        // did not travel.
        expect(channel.isDefault, `${g.key}/${channel.channelKind}`).toBe(true);
      }
    }

    const withBody = await patch(
      {
        userId: theirs.id,
        preferences: [{ groupKey: "order_lifecycle", channelKind: "email", enabled: false }],
      },
      mine.cookie,
    );
    expect(withBody.statusCode, "the body is closed, so a person named in it is a 400").toBe(400);
    const theirRows = await prisma.notificationPreference.findMany({
      where: { userId: theirs.id },
    });
    expect(theirRows).toHaveLength(1);
    expect(theirRows[0]!.enabled, "their answer was not overwritten").toBe(false);
  });

  it("creates no row by READING — an absent preference is not an absent notification", async () => {
    const me = await asUser(app);
    await get(me.cookie);
    // Over this person's own rows, not a global count: the send path and the
    // fixtures both write elsewhere, and a global zero would be an accident.
    expect(await prisma.notificationPreference.count({ where: { userId: me.id } })).toBe(0);
  });

  it("hides the operator groups entirely (#153)", async () => {
    const me = await asUser(app);
    const keys = groups(await get(me.cookie)).map((g) => g.key);
    for (const opsGroup of ["ops_security", "ops_commerce", "ops_platform", "ops_inbox"]) {
      expect(
        keys,
        `${opsGroup} is an organisation's recipient list, not a person's choice`,
      ).not.toContain(opsGroup);
    }
  });

  it("marks a mandatory group and says WHY, beside the switch", async () => {
    const me = await asUser(app);
    const list = groups(await get(me.cookie));
    const security = group(list, "account_security");
    expect(security.mandatory).toBe(true);
    expect(security.mandatoryReason).toBe(NOTIFICATION_GROUPS.account_security.mandatoryReason);
    expect(group(list, "order_lifecycle").mandatory).toBe(false);
    expect(group(list, "order_lifecycle").mandatoryReason).toBeNull();

    // 🔴 AC 9 asks for a biconditional, not two examples: a reason exists
    // EXACTLY when the group is mandatory. A group marked mandatory with no
    // reason is a switch a person cannot move and cannot find out why, and a
    // reason on an optional group is a sentence nothing justifies.
    for (const g of list) {
      expect(typeof g.mandatoryReason === "string", `${g.key} reason`).toBe(g.mandatory);
      if (g.mandatory) expect(g.mandatoryReason!.length, `${g.key} reason`).toBeGreaterThan(0);
    }
    // Non-vacuous: the vocabulary holds at least one of each, or the loop above
    // asserts a biconditional over a set with one side empty.
    expect(list.some((g) => g.mandatory)).toBe(true);
    expect(list.some((g) => !g.mandatory)).toBe(true);
  });

  it("defaults marketing to OFF and everything else to ON (D51.2)", async () => {
    const me = await asUser(app);
    const list = groups(await get(me.cookie));
    for (const g of list) {
      for (const channel of g.channels) {
        expect(channel.enabled, `${g.key}/${channel.channelKind}`).toBe(!g.marketing);
      }
    }
    // Non-vacuous: there is at least one of each in the vocabulary, or the loop
    // above proves nothing about the asymmetry it is asserting.
    expect(list.some((g) => g.marketing)).toBe(true);
    expect(list.some((g) => !g.marketing)).toBe(true);
  });

  it("🔴 F-240: switching marketing on for somebody who never consented starts the double opt-in", async () => {
    const me = await asUser(app);
    const res = await patch(
      { preferences: [{ groupKey: "marketing", channelKind: "email", enabled: true }] },
      me.cookie,
    );
    expect(res.statusCode).toBe(200);

    // The answer says what is true: the switch is the person's decision, the
    // consent is pending until they follow the link.
    expect(group(groups(res), "marketing").consent).toBe("pending");
    const row = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email: me.email } });
    expect(row.consentStatus).toBe("PENDING");

    // The same confirmation mail subscribing sends, to the account's address.
    const sent = mockNotify.notify.mock.calls.filter((c) => c[0] === "newsletter.confirm");
    expect(sent).toHaveLength(1);
    expect(sent[0]![2]).toMatchObject({ user: me.email });
    expect(String((sent[0]![1] as Record<string, string>).confirmUrl)).toContain(
      "/newsletter/confirm/",
    );

    // Nothing is marketing until the link is followed, and the account's flag waits.
    expect((await prisma.user.findUniqueOrThrow({ where: { id: me.id } })).marketingConsent).toBe(
      false,
    );

    // Following the link is the consent.
    const token = String((sent[0]![1] as Record<string, string>).confirmUrl)
      .split("/")
      .pop()!;
    const followed = await app.inject({ method: "GET", url: `/newsletter/confirm/${token}` });
    expect(followed.statusCode).toBe(302);
    expect(group(groups(await get(me.cookie)), "marketing").consent).toBe("granted");
  });

  it("F-240: nothing is started for somebody who already consented, or who switches it off", async () => {
    const me = await asUser(app);
    await prisma.newsletterSubscriber.create({
      data: { email: me.email, consentStatus: "SUBSCRIBED", confirmedAt: new Date() },
    });
    const on = await patch(
      { preferences: [{ groupKey: "marketing", channelKind: "email", enabled: true }] },
      me.cookie,
    );
    expect(group(groups(on), "marketing").consent).toBe("granted");
    await patch(
      { preferences: [{ groupKey: "marketing", channelKind: "email", enabled: false }] },
      me.cookie,
    );
    const other = await asUser(app);
    const off = await patch(
      { preferences: [{ groupKey: "marketing", channelKind: "email", enabled: false }] },
      other.cookie,
    );
    expect(group(groups(off), "marketing").consent).toBe("none");
    expect(mockNotify.notify.mock.calls.filter((c) => c[0] === "newsletter.confirm")).toHaveLength(
      0,
    );
  });

  it("reads a newsletter subscriber's marketing switch as ON (D51.2)", async () => {
    const me = await asUser(app);
    await prisma.newsletterSubscriber.create({
      data: { email: me.email, consentStatus: "SUBSCRIBED", confirmedAt: new Date() },
    });

    const list = groups(await get(me.cookie));

    // The consent record IS the opt-in. Showing OFF here would tell somebody
    // who subscribed that they had not, and the switch they then moved would
    // write a row that changed nothing.
    for (const g of list.filter((entry) => entry.marketing)) {
      for (const channel of g.channels) {
        expect(channel.enabled, `${g.key}/${channel.channelKind}`).toBe(true);
        expect(channel.isDefault, `${g.key}/${channel.channelKind}`).toBe(true);
      }
    }
    expect(list.some((g) => g.marketing)).toBe(true);
  });

  /**
   * M51 T51.4c (D51.3.3) — a switch that is wired to something.
   *
   * The exclusion is asserted over the rendered body in
   * `notification-tracking.test.ts`; this is the other half, that a person can
   * actually reach it. A flag with no way to set it is the settings-table
   * failure the rest of this surface is careful about.
   */
  it("lets a person switch open and click tracking off (D51.3.3)", async () => {
    const me = await asUser(app);

    expect((await get(me.cookie)).json().tracking).toEqual({ enabled: true });

    const res = await patch({ tracking: { enabled: false } }, me.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json().tracking).toEqual({ enabled: false });
    // Stored as `trackingOptOut`, read back the way round a person thinks
    // about it — nobody sets "opt out" to false.
    expect((await prisma.user.findUniqueOrThrow({ where: { id: me.id } })).trackingOptOut).toBe(
      true,
    );
  });

  it("changes tracking without resending eighteen groups it did not touch", async () => {
    const me = await asUser(app);
    await patch(
      { preferences: [{ groupKey: "marketing", channelKind: "email", enabled: true }] },
      me.cookie,
    );

    await patch({ tracking: { enabled: false } }, me.cookie);

    // The group answer survives a tracking-only patch. A body requiring both
    // halves is how a screen that never rendered a group writes its default
    // over somebody's answer.
    const rows = await prisma.notificationPreference.findMany({ where: { userId: me.id } });
    expect(rows.map((r) => ({ group: r.groupKey, enabled: r.enabled }))).toEqual([
      { group: "marketing", enabled: true },
    ]);
  });

  it("answers in the caller's locale", async () => {
    const me = await asUser(app);
    const en = await app.inject({
      method: "GET",
      url: URL,
      headers: { cookie: me.cookie, "accept-language": "en" },
    });
    const fa = await app.inject({
      method: "GET",
      url: URL,
      headers: { cookie: me.cookie, "accept-language": "fa" },
    });
    expect(group(groups(fa), "money").label).not.toBe(group(groups(en), "money").label);
  });

  it("is 401 for a guest, on both endpoints", async () => {
    expect((await get(asGuest().cookie)).statusCode).toBe(401);
    expect(
      (await patch({ preferences: [{ groupKey: "order_lifecycle", channelKind: "email" }] }))
        .statusCode,
    ).toBe(401);
  });
});

describe("GET /me/notification-preferences — F-556: the page reads what the send reads", () => {
  it("🔴 F-556: a switch the older preference bag mutes reads as off, and the rest are untouched", async () => {
    const { getEventDefinition } =
      await import("../../../src/services/notifications/events/registry.js");
    const shipped = getEventDefinition("order.shipped")!;
    const me = await asUser(app);
    const before = group(groups(await get(me.cookie)), shipped.group);
    expect(before.channels.every((channel) => channel.enabled)).toBe(true);

    // No row of the matrix: only the flat bag, which the send honours.
    await prisma.user.update({
      where: { id: me.id },
      data: { preferences: { "notifications.order_updates": false } },
    });

    const after = group(groups(await get(me.cookie)), shipped.group);
    const email = after.channels.find((channel) => channel.channelKind === "email")!;
    expect(email).toMatchObject({ enabled: false, isDefault: true });
    // A group the bag does not name is as it was.
    const other = groups(await get(me.cookie)).find(
      (candidate) =>
        !candidate.marketing && !candidate.mandatory && candidate.key !== shipped.group,
    )!;
    expect(other.channels.some((channel) => channel.enabled)).toBe(true);
  });
});

describe("PATCH /me/notification-preferences — F-554: a refusal leaves nothing half saved", () => {
  it("🔴 F-554: tracking is not changed when the list is refused with 422", async () => {
    const me = await asUser(app);
    const before = await prisma.user.findUniqueOrThrow({ where: { id: me.id } });
    expect(before.trackingOptOut).toBe(false);

    const res = await patch(
      {
        tracking: { enabled: false },
        preferences: [{ groupKey: "account_security", channelKind: "email", enabled: false }],
      },
      me.cookie,
    );

    expect(res.statusCode).toBe(422);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: me.id } })).trackingOptOut).toBe(
      false,
    );
  });

  it("F-554: both are saved together when the list is good", async () => {
    const me = await asUser(app);
    const res = await patch(
      {
        tracking: { enabled: false },
        preferences: [{ groupKey: "order_lifecycle", channelKind: "email", enabled: false }],
      },
      me.cookie,
    );
    expect(res.statusCode).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: me.id } })).trackingOptOut).toBe(
      true,
    );
    expect(res.json().tracking).toEqual({ enabled: false });
    expect(
      await prisma.notificationPreference.count({ where: { userId: me.id, enabled: false } }),
    ).toBe(1);
  });
});

describe("PATCH /me/notification-preferences — deciding what reaches me", () => {
  it("stores a switch and reads it back, no longer as a default", async () => {
    const me = await asUser(app);
    const res = await patch(
      { preferences: [{ groupKey: "order_lifecycle", channelKind: "email", enabled: false }] },
      me.cookie,
    );
    expect(res.statusCode).toBe(200);

    const email = group(groups(res), "order_lifecycle").channels.find(
      (c) => c.channelKind === "email",
    )!;
    expect(email.enabled).toBe(false);
    expect(email.isDefault).toBe(false);

    const rows = await prisma.notificationPreference.findMany({ where: { userId: me.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      groupKey: "order_lifecycle",
      channelKind: "email",
      enabled: false,
    });
  });

  it("writes ONLY what was named — a partial patch does not switch marketing on", async () => {
    const me = await asUser(app);
    await patch(
      { preferences: [{ groupKey: "order_lifecycle", channelKind: "email", enabled: false }] },
      me.cookie,
    );
    // Asserted over the STORED rows and not the response: the response would
    // show marketing off either way, because off is also its default. The bug
    // this catches is a screen that posts its whole tree back and writes a
    // default over an answer.
    const rows = await prisma.notificationPreference.findMany({ where: { userId: me.id } });
    expect(rows.map((r) => r.groupKey)).toEqual(["order_lifecycle"]);
  });

  it("updates rather than duplicating when the same switch is set twice", async () => {
    const me = await asUser(app);
    const body = {
      preferences: [{ groupKey: "order_lifecycle", channelKind: "email", enabled: false }],
    };
    await patch(body, me.cookie);
    await patch(
      { preferences: [{ groupKey: "order_lifecycle", channelKind: "email", enabled: true }] },
      me.cookie,
    );
    const rows = await prisma.notificationPreference.findMany({ where: { userId: me.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.enabled).toBe(true);
  });

  it("🔒 REFUSES switching off a mandatory group, rather than accepting and ignoring it", async () => {
    const me = await asUser(app);
    const res = await patch(
      { preferences: [{ groupKey: "account_security", channelKind: "email", enabled: false }] },
      me.cookie,
    );
    expect(res.statusCode).toBe(422);
    expect(fieldsOf(res)).toHaveProperty("preferences.0.enabled");

    // And nothing was written. A refusal that half-applies is worse than one
    // that accepts, because the person is told no and the row says yes.
    expect(await prisma.notificationPreference.count({ where: { userId: me.id } })).toBe(0);
  });

  it("🔒 refuses the whole request when one entry is bad, naming the entry", async () => {
    const me = await asUser(app);
    const res = await patch(
      {
        preferences: [
          { groupKey: "order_lifecycle", channelKind: "email", enabled: false },
          { groupKey: "account_security", channelKind: "email", enabled: false },
        ],
      },
      me.cookie,
    );
    expect(res.statusCode).toBe(422);
    // The INDEX is named, because "invalid" leaves a client guessing which of
    // eighteen switches it got wrong.
    expect(Object.keys(fieldsOf(res))).toEqual(["preferences.1.enabled"]);
    // The good entry did not land either: a partial write leaves preferences
    // half-applied with nothing saying which half.
    expect(await prisma.notificationPreference.count({ where: { userId: me.id } })).toBe(0);
  });

  it("refuses a cadence on a group that is never digested", async () => {
    const me = await asUser(app);
    const res = await patch(
      {
        preferences: [{ groupKey: "membership_lifecycle", channelKind: "email", cadence: "daily" }],
      },
      me.cookie,
    );
    expect(res.statusCode).toBe(422);
    expect(fieldsOf(res)).toHaveProperty("preferences.0.cadence");
  });

  it("accepts a cadence on a group that IS digested", async () => {
    const me = await asUser(app);
    const res = await patch(
      { preferences: [{ groupKey: "order_lifecycle", channelKind: "email", cadence: "daily" }] },
      me.cookie,
    );
    expect(res.statusCode).toBe(200);
    expect(
      group(groups(res), "order_lifecycle").channels.find((c) => c.channelKind === "email")!
        .cadence,
    ).toBe("daily");
  });

  it("🔒 a patch merges over what is stored: a muted group stays muted when only its rhythm changes (F-062)", async () => {
    const me = await asUser(app);
    const email = (res: { json: () => unknown }) =>
      group(groups(res), "order_lifecycle").channels.find((c) => c.channelKind === "email")!;
    await patch(
      { preferences: [{ groupKey: "order_lifecycle", channelKind: "email", enabled: false }] },
      me.cookie,
    );

    const cadenceOnly = await patch(
      { preferences: [{ groupKey: "order_lifecycle", channelKind: "email", cadence: "daily" }] },
      me.cookie,
    );
    expect(cadenceOnly.statusCode).toBe(200);
    expect(email(cadenceOnly), "the rhythm changed and the switch did not").toMatchObject({
      enabled: false,
      cadence: "daily",
    });

    // And the other way round: naming only the switch keeps the rhythm.
    const switchOnly = await patch(
      { preferences: [{ groupKey: "order_lifecycle", channelKind: "email", enabled: true }] },
      me.cookie,
    );
    expect(email(switchOnly)).toMatchObject({ enabled: true, cadence: "daily" });
    expect(email(await get(me.cookie))).toMatchObject({ enabled: true, cadence: "daily" });
  });

  it("refuses an unknown group, channel or cadence at the schema edge", async () => {
    const me = await asUser(app);
    for (const [bad, field] of [
      [{ groupKey: "invented", channelKind: "email" }, "groupKey"],
      [{ groupKey: "order_lifecycle", channelKind: "telepathy" }, "channelKind"],
      [{ groupKey: "order_lifecycle", channelKind: "email", cadence: "hourly-ish" }, "cadence"],
    ] as const) {
      const res = await patch({ preferences: [bad] }, me.cookie);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      // 🔴 AC 5 asks for more than a refusal: the offending entry named BY ITS
      // INDEX. A client posting eighteen switches and told only "invalid" has
      // to guess which one, and the guess it makes is usually "all of them".
      const named = Object.keys(fieldsOf(res));
      expect(named, JSON.stringify(bad)).toContain(`preferences.0.${field}`);
    }
  });

  it("🔴 AC 5 — a bad entry deep in the list is named at ITS index, not at zero", async () => {
    const me = await asUser(app);
    // 🔴 The offending entry must be one the SERVICE refuses, not one the body
    // schema does. An unknown group key never reaches `updateNotificationPreferences`
    // — AJV rejects it at the edge — so a version of this test using one would
    // be asserting AJV's index reporting and would stay green while the
    // service's own numbering was wrong. Caught by sabotage: forcing every
    // service refusal to report index 0 left that version passing.
    const res = await patch(
      {
        preferences: [
          { groupKey: "order_lifecycle", channelKind: "email", enabled: false },
          { groupKey: "enquiries", channelKind: "email", enabled: false },
          { groupKey: "account_security", channelKind: "email", enabled: false },
        ],
      },
      me.cookie,
    );

    expect(res.statusCode).toBe(422);
    const named = Object.keys(fieldsOf(res));
    // Index 2, not index 0. A service that reports the first path it built
    // rather than the failing one is indistinguishable from a correct one when
    // every test sends a single-entry list — and single-entry lists are what
    // one naturally writes.
    expect(named).toEqual(["preferences.2.enabled"]);
    expect(await prisma.notificationPreference.count({ where: { userId: me.id } })).toBe(0);
  });

  it("refuses a channel the group's events never route to", async () => {
    const me = await asUser(app);
    // `enquiries` (form acknowledgements) is email-only in the registry, so a
    // switch for SMS there would store a value nothing ever reads.
    const offered = group(groups(await get(me.cookie)), "enquiries").channels.map(
      (c) => c.channelKind,
    );
    expect(offered).toEqual(["email"]);
    const res = await patch(
      { preferences: [{ groupKey: "enquiries", channelKind: "sms", enabled: false }] },
      me.cookie,
    );
    expect(res.statusCode).toBe(422);
    expect(fieldsOf(res)).toHaveProperty("preferences.0.channelKind");
  });

  it("🔒 keeps one account's preferences out of another's", async () => {
    const mine = await asUser(app);
    const theirs = await asUser(app);
    await patch(
      { preferences: [{ groupKey: "order_lifecycle", channelKind: "email", enabled: false }] },
      mine.cookie,
    );
    // There is no route parameter naming a person, so this is not an ownership
    // check being tested — it is the ABSENCE of one being verified: the read is
    // scoped by the session and there is nothing to forget.
    const other = group(groups(await get(theirs.cookie)), "order_lifecycle").channels.find(
      (c) => c.channelKind === "email",
    )!;
    // As one object, so an unscoped read fails with the OTHER person's answer
    // printed rather than with `expected false to be true`.
    expect({ enabled: other.enabled, isDefault: other.isDefault }).toEqual({
      enabled: true,
      isDefault: true,
    });
    expect(await prisma.notificationPreference.count({ where: { userId: theirs.id } })).toBe(0);
  });
});
