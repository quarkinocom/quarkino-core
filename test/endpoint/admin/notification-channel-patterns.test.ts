import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A gateway's approved pattern, bound to an event on one channel, and the form
 * an event's text messages take (M80 T80.10).
 *
 * A pattern is written and approved at the gateway. What an operator does here
 * is say which code a channel sends for which event and language, and which
 * event variable feeds each of the pattern's parameters. The gateway is a
 * double of `fetch`: no test reaches the network.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { setFeature } = await import("../../helpers/features.js");
const { asAdminWithCapability } = await import("../../helpers/actors.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { syncNotificationEvents } =
  await import("../../../src/services/notifications/events/sync.js");
const { notify } = await import("../../../src/services/notifications/notify.js");
const { notificationEventCatalogue } =
  await import("../../../src/services/notifications/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");
const { fieldsHash } = await import("../../../src/data/reference/ledger.js");

const ROOT = "/admin/notifications/channels";
/** One whose texts may go either way, and which may be switched off. */
const ORDINARY = "form.submission_ack";
const EVENT = "auth.otp_code_sms";

let app: FastifyInstance;
let fetchMock: ReturnType<typeof vi.fn>;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await setFeature("sms_notifications", true);
  await syncNotificationEvents(prisma);
  vi.clearAllMocks();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const operator = () => asAdminWithCapability(app, ["notifications:manage"] as never);
const outsider = () => asAdminWithCapability(app, ["media:manage"] as never);

const gateway = (type: "SMS_IPPANEL" | "SMS_TWILIO" = "SMS_IPPANEL", name = "ippanel") =>
  prisma.notificationChannel.create({
    data: {
      name: `${name}-${Math.random().toString(36).slice(2, 8)}`,
      type,
      isActive: true,
      destinationMatch: [],
      config:
        type === "SMS_IPPANEL" ? { apiKey: encryptSecret("a-key"), fromNumber: "+983000505" } : {},
    },
  });

/** What the gateway answers about the approved pattern. */
function gatewayKnows(status = "active", names = ["name", "verification-code"]) {
  fetchMock.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({
      data: { pattern_status: status, variable: names.map((name) => ({ name, type: "string" })) },
      meta: { status: true, message_code: "200-1" },
    }),
  });
}
const gatewayAnswers = (status: number) =>
  fetchMock.mockResolvedValueOnce({ ok: false, status, json: async () => ({}) });

const BINDING = {
  eventKey: EVENT,
  audience: "USER",
  locale: "en",
  patternRef: "apv2ulg289",
  params: [
    { param: "name", variable: "expiresAt" },
    { param: "verification-code", variable: "code" },
  ],
};

const bind = (cookie: string, channelId: string, payload: Record<string, unknown> = BINDING) =>
  app.inject({
    method: "PUT",
    url: `${ROOT}/${channelId}/patterns`,
    headers: { cookie },
    payload,
  });
const list = (cookie: string, channelId: string) =>
  app.inject({ method: "GET", url: `${ROOT}/${channelId}/patterns`, headers: { cookie } });

describe("PUT /admin/notifications/channels/{id}/patterns — bind an approved pattern", () => {
  it("S1 200 — stores the code and the mapping, and says what the gateway said", async () => {
    const admin = await operator();
    const channel = await gateway();
    gatewayKnows();

    const res = await bind(admin.cookie, channel.id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      pattern: {
        channelId: channel.id,
        eventKey: EVENT,
        audience: "USER",
        locale: "en",
        patternRef: "apv2ulg289",
        params: BINDING.params,
      },
      check: { usable: true, status: "active" },
    });
    // The gateway was asked about THIS code, with the channel's own key.
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      "https://edge.ippanel.com/v1/api/patterns/apv2ulg289",
    );
    expect(await prisma.notificationChannelPattern.count()).toBe(1);
  });

  it("S2 200 — binding the same event and language again replaces it", async () => {
    const admin = await operator();
    const channel = await gateway();
    gatewayKnows();
    await bind(admin.cookie, channel.id);
    gatewayKnows();
    const again = await bind(admin.cookie, channel.id, { ...BINDING, patternRef: "another1" });
    expect(again.json().pattern.patternRef).toBe("another1");
    expect(await prisma.notificationChannelPattern.count()).toBe(1);
  });

  it("S3 200 — a pattern still pending is bound, and the answer says it is not usable yet", async () => {
    const admin = await operator();
    const channel = await gateway();
    gatewayKnows("pending");
    const res = await bind(admin.cookie, channel.id);
    expect(res.statusCode).toBe(200);
    expect(res.json().check).toEqual({ usable: false, status: "pending" });
  });

  it("S4 200 — a gateway that cannot be reached is not a refusal: saved, unchecked", async () => {
    const admin = await operator();
    const channel = await gateway();
    gatewayAnswers(503);
    const res = await bind(admin.cookie, channel.id);
    expect(res.statusCode).toBe(200);
    expect(res.json().check).toBeNull();
  });

  it("S5 422 — a code the gateway does not know", async () => {
    const admin = await operator();
    const channel = await gateway();
    gatewayAnswers(404);
    const res = await bind(admin.cookie, channel.id);
    expect(res.statusCode).toBe(422);
    expect(res.body).toContain("notification.pattern_unknown_at_gateway");
    expect(await prisma.notificationChannelPattern.count()).toBe(0);
  });

  it("S6 422 — parameters that are not the pattern's, naming the pattern's", async () => {
    const admin = await operator();
    const channel = await gateway();
    gatewayKnows("active", ["name", "verification-code"]);
    const res = await bind(admin.cookie, channel.id, {
      ...BINDING,
      params: [{ param: "code", variable: "code" }],
    });
    expect(res.statusCode).toBe(422);
    expect(res.body).toContain("notification.pattern_params_mismatch");
    expect(res.body).toContain("verification-code");
  });

  it("S7 422 — a variable the event does not have, and a parameter named twice", async () => {
    const admin = await operator();
    const channel = await gateway();
    const undeclared = await bind(admin.cookie, channel.id, {
      ...BINDING,
      params: [{ param: "name", variable: "firstName" }],
    });
    expect(undeclared.statusCode).toBe(422);
    expect(undeclared.body).toContain("notification.pattern_args_undeclared");

    const twice = await bind(admin.cookie, channel.id, {
      ...BINDING,
      params: [
        { param: "name", variable: "code" },
        { param: "name", variable: "expiresAt" },
      ],
    });
    expect(twice.statusCode).toBe(422);
    expect(twice.body).toContain("notification.pattern_params_repeated");
    // Refused before the gateway is asked anything.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("S8 422 — an event that is not sent by text, an audience it has not, a language not enabled", async () => {
    const admin = await operator();
    const channel = await gateway();
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ eventKey: "auth.otp_code" }, "notification.pattern_event_has_no_sms"],
      [{ audience: "ADMIN" }, "notification.pattern_audience_not_of_event"],
      [{ locale: "xx" }, "notification.pattern_locale_not_enabled"],
    ];
    const seen: string[] = [];
    for (const [over, key] of cases) {
      const res = await bind(admin.cookie, channel.id, { ...BINDING, ...over });
      seen.push(`${res.statusCode} ${res.body.includes(key)}`);
    }
    expect(seen).toEqual(["422 true", "422 true", "422 true"]);
  });

  it("S9 404 / 409 — no such channel, no such event, and a gateway with no patterns", async () => {
    const admin = await operator();
    expect((await bind(admin.cookie, "nope")).statusCode).toBe(404);

    const channel = await gateway();
    expect(
      (await bind(admin.cookie, channel.id, { ...BINDING, eventKey: "no.such" })).statusCode,
    ).toBe(404);

    const plain = await gateway("SMS_TWILIO", "twilio");
    const res = await bind(admin.cookie, plain.id);
    expect(res.statusCode).toBe(409);
    expect(res.body).toContain("notification.channel_sends_no_patterns");
  });

  it("S10 401 / 403 — nobody, and an operator without the permission", async () => {
    const channel = await gateway();
    const anonymous = await app.inject({
      method: "PUT",
      url: `${ROOT}/${channel.id}/patterns`,
      payload: BINDING,
    });
    expect(anonymous.statusCode).toBe(401);
    expect((await bind((await outsider()).cookie, channel.id)).statusCode).toBe(403);
  });
});

describe("GET /admin/notifications/channels/{id}/patterns — what a channel sends by pattern", () => {
  it("S1 200 — lists the bindings and how the gateway takes values", async () => {
    const admin = await operator();
    const channel = await gateway();
    const empty = await list(admin.cookie, channel.id);
    expect(empty.json()).toEqual({ params: "named", patterns: [] });

    gatewayKnows();
    await bind(admin.cookie, channel.id);
    const res = await list(admin.cookie, channel.id);
    expect(res.statusCode).toBe(200);
    expect(res.json().patterns).toHaveLength(1);
    expect(res.json().patterns[0]).toMatchObject({ eventKey: EVENT, patternRef: "apv2ulg289" });
  });

  it("S2 another channel's bindings are not this channel's", async () => {
    const admin = await operator();
    const first = await gateway();
    const second = await gateway("SMS_IPPANEL", "second");
    gatewayKnows();
    await bind(admin.cookie, first.id);
    expect((await list(admin.cookie, second.id)).json().patterns).toEqual([]);
  });

  it("S3 401 / 403 / 404 / 409", async () => {
    const channel = await gateway();
    const plain = await gateway("SMS_TWILIO", "twilio");
    const admin = await operator();
    const seen = [
      (await app.inject({ method: "GET", url: `${ROOT}/${channel.id}/patterns` })).statusCode,
      (await list((await outsider()).cookie, channel.id)).statusCode,
      (await list(admin.cookie, "nope")).statusCode,
      (await list(admin.cookie, plain.id)).statusCode,
    ];
    expect(seen).toEqual([401, 403, 404, 409]);
  });
});

describe("DELETE /admin/notifications/channels/{id}/patterns/{patternId} — unbind", () => {
  it("S1 204 — removes it; S2 404 — twice, or through another channel", async () => {
    const admin = await operator();
    const channel = await gateway();
    const other = await gateway("SMS_IPPANEL", "other");
    gatewayKnows();
    const { pattern } = (await bind(admin.cookie, channel.id)).json();
    // The event is sent as a pattern, so the LAST binding is not removable
    // (F-537): another channel holds a second one.
    await prisma.notificationChannelPattern.create({
      data: {
        channelId: other.id,
        eventKey: EVENT,
        audience: "USER",
        locale: "en",
        patternRef: "other-code",
        params: [],
      },
    });
    const remove = (channelId: string) =>
      app.inject({
        method: "DELETE",
        url: `${ROOT}/${channelId}/patterns/${pattern.id}`,
        headers: { cookie: admin.cookie },
      });

    // An id is not a way into another channel's configuration.
    expect((await remove(other.id)).statusCode).toBe(404);
    expect(await prisma.notificationChannelPattern.count()).toBe(2);

    expect((await remove(channel.id)).statusCode).toBe(204);
    expect((await remove(channel.id)).statusCode).toBe(404);
    expect(await prisma.notificationChannelPattern.count()).toBe(1);
  });

  it("S3 401 / 403", async () => {
    const channel = await gateway();
    const url = `${ROOT}/${channel.id}/patterns/anything`;
    expect((await app.inject({ method: "DELETE", url })).statusCode).toBe(401);
    const res = await app.inject({
      method: "DELETE",
      url,
      headers: { cookie: (await outsider()).cookie },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("PATCH /admin/notifications/events/{key} — the form an event's text takes", () => {
  const patch = (cookie: string, key: string, payload: Record<string, unknown>) =>
    app.inject({
      method: "PATCH",
      url: `/admin/notifications/events/${key}`,
      headers: { cookie },
      payload,
    });

  it("🔴 the upgrade that lets an event go as a text leaves a form an operator chose alone", async () => {
    const admin = await operator();
    const keys = ["account.welcome", "auth.new_device", "invoice.overdue"];
    const [untouched, returned, chosen] = keys as [string, string, string];
    const old = () =>
      prisma.notificationEvent.updateMany({
        where: { key: { in: [untouched, returned] } },
        data: { smsForm: "either" },
      });
    await old();
    // One was changed and changed back; one says text; one was only switched off.
    await patch(admin.cookie, returned, { smsForm: "text" });
    await patch(admin.cookie, returned, { smsForm: "either" });
    await patch(admin.cookie, chosen, { smsForm: "text" });
    await patch(admin.cookie, untouched, { isEnabled: false });

    // What the release before wrote in the ledger: its default, untouched.
    const hash = fieldsHash({ isEnabled: true, smsForm: "either" }, ["isEnabled", "smsForm"]);
    for (const rowKey of keys) {
      const id = { definition: "notifications.events", rowKey };
      await prisma.referenceDataLedger.upsert({
        where: { definition_rowKey: id },
        update: { hash },
        create: { ...id, owner: "kernel", hash, appliedVersion: "1.0.0" },
      });
    }

    const migration = readFileSync(
      "prisma/migrations/20270301090100_account_and_invoice_texts/migration.sql",
      "utf8",
    );
    for (const statement of migration.replace(/^--.*$/gm, "").split(";")) {
      if (statement.trim()) await prisma.$executeRawUnsafe(statement);
    }
    // As an upgrade does, the reference data follows, and has its own idea of a default.
    await syncReference(notificationEventCatalogue);
    const forms = await prisma.notificationEvent.findMany({ where: { key: { in: keys } } });
    expect(Object.fromEntries(forms.map((row) => [row.key, row.smsForm]))).toEqual({
      [untouched]: "pattern",
      [returned]: "either",
      [chosen]: "text",
    });
  });

  it("a code is declared `pattern`, an ordinary event `either`, and an operator may change it", async () => {
    const admin = await operator();
    const read = async (key: string) =>
      (
        await app.inject({
          method: "GET",
          url: `/admin/notifications/events/${key}`,
          headers: { cookie: admin.cookie },
        })
      ).json().smsForm;

    expect(await read(EVENT)).toBe("pattern");
    expect(await read(ORDINARY)).toBe("either");

    const res = await patch(admin.cookie, EVENT, { smsForm: "either" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ smsForm: "either", isEnabled: true });

    // A re-sync of the registry does not take the operator's choice back.
    await syncNotificationEvents(prisma);
    expect(await read(EVENT)).toBe("either");
  });

  it("still takes `isEnabled` alone, and refuses an empty body and an unknown form", async () => {
    const admin = await operator();
    // An event of a group nobody may switch off is refused (F-552), so this
    // one is an ordinary event.
    expect((await patch(admin.cookie, ORDINARY, { isEnabled: false })).json()).toMatchObject({
      isEnabled: false,
      smsForm: "either",
    });
    expect((await patch(admin.cookie, EVENT, {})).statusCode).toBe(400);
    expect((await patch(admin.cookie, EVENT, { smsForm: "voice" })).statusCode).toBe(400);
  });
});

describe("a send carries each channel's own pattern (the delivery job)", () => {
  const jobOf = () =>
    queues.notificationDeliveryQueue.add.mock.calls.at(-1)![1] as {
      rendered: Record<string, { text?: string }>;
      patterns?: { form: string; byChannel: Record<string, Record<string, unknown>> } | null;
    };

  it("names the code and the values for the channel it is bound on, beside the text", async () => {
    const admin = await operator();
    const channel = await gateway();
    gatewayKnows();
    await bind(admin.cookie, channel.id);

    await notify(EVENT, { code: "48213", expiresAt: "in 2 minutes" }, { user: "+989121234567" });

    const job = jobOf();
    expect(job.patterns).toEqual({
      form: "pattern",
      byChannel: {
        [channel.id]: {
          shape: "pattern",
          to: "+989121234567",
          patternRef: "apv2ulg289",
          args: ["in 2 minutes", "48213"],
          values: { name: "in 2 minutes", "verification-code": "48213" },
        },
      },
    });
    // The text is rendered too: what a gateway with no patterns on the same route sends.
    expect(job.rendered.text?.text).toContain("48213");
  });

  it("has no pattern for a channel nothing is bound on, and none at all without such a gateway", async () => {
    const channel = await gateway();
    await notify(EVENT, { code: "48213", expiresAt: "soon" }, { user: "+989121234567" });
    expect(jobOf().patterns).toEqual({ form: "pattern", byChannel: {} });

    await prisma.notificationChannel.delete({ where: { id: channel.id } });
    await gateway("SMS_TWILIO", "twilio");
    await notify(EVENT, { code: "11111", expiresAt: "soon" }, { user: "+989121234568" });
    expect(jobOf().patterns).toBeNull();
  });

  it("falls back to the default language's pattern for a recipient of another", async () => {
    const admin = await operator();
    const channel = await gateway();
    gatewayKnows();
    await bind(admin.cookie, channel.id);
    await notify(
      EVENT,
      { code: "22222", expiresAt: "soon" },
      { user: "+989121234569", locale: "fa" },
    );
    expect(jobOf().patterns?.byChannel[channel.id]).toMatchObject({ patternRef: "apv2ulg289" });
  });
});
