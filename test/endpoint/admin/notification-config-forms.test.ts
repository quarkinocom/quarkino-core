import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdminWithCapability } from "../../helpers/actors.js";
import { expectFieldValidationError } from "../../helpers/contract.js";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { registeredProviders } =
  await import("../../../src/services/notifications/providers/registry.js");
const { setFeature } = await import("../../helpers/features.js");
const { keyExists } = await import("../../../src/i18n/message-catalog.js");

const BASE = "/admin/notifications/channels";
const MANAGE = ["notifications:manage"] as const;
const SID = `AC${"a".repeat(32)}`;

describe("GET /admin/notifications/providers — #146: a format a form can read", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    await setFeature("sms_notifications", true);
  });

  it("🔴 F-146.1: every field with a pattern publishes it with the words for it, and the pattern IS the check", async () => {
    const admin = await asAdminWithCapability(app, MANAGE as never);
    const res = await app.inject({
      method: "GET",
      url: "/admin/notifications/providers",
      headers: { cookie: admin.cookie! },
    });
    expect(res.statusCode).toBe(200);
    const published = new Map<string, Record<string, unknown>>();
    for (const channel of res.json().channels) {
      for (const provider of channel.providers) {
        for (const field of provider.configFields) {
          published.set(`${provider.type}.${field.name}`, field);
        }
      }
    }
    let withPattern = 0;
    for (const provider of registeredProviders()) {
      for (const field of provider.configFields ?? []) {
        const one = published.get(`${provider.type}.${field.name}`)!;
        if (!field.pattern) {
          expect(one.pattern, `${provider.type}.${field.name}`).toBeUndefined();
          continue;
        }
        withPattern++;
        // What a client compiles is the very expression the save runs.
        expect(one.pattern, `${provider.type}.${field.name} publishes its pattern`).toBe(
          field.pattern.source,
        );
        expect(
          one.patternMessageKey,
          `${provider.type}.${field.name} has no patternMessageKey`,
        ).toBe(field.patternMessageKey);
        for (const locale of ["en", "fa"]) {
          expect(
            keyExists(one.patternMessageKey as string, locale),
            `${one.patternMessageKey as string} is missing in ${locale}`,
          ).toBe(true);
        }
      }
    }
    expect(withPattern).toBeGreaterThanOrEqual(8);
  });

  it("🔴 #172: every field says whether it scopes a stored secret, as the provider declares it", async () => {
    const admin = await asAdminWithCapability(app, MANAGE as never);
    const res = await app.inject({
      method: "GET",
      url: "/admin/notifications/providers",
      headers: { cookie: admin.cookie! },
    });
    expect(res.statusCode).toBe(200);
    const published = new Map<string, Record<string, unknown>>();
    for (const channel of res.json().channels) {
      for (const provider of channel.providers) {
        for (const field of provider.configFields) {
          published.set(`${provider.type}.${field.name}`, field);
        }
      }
    }
    let scoping = 0;
    for (const provider of registeredProviders()) {
      for (const field of provider.configFields ?? []) {
        const one = published.get(`${provider.type}.${field.name}`)!;
        if (field.scopesSecret === true) scoping++;
        expect(one.scopesSecret, `${provider.type}.${field.name}`).toBe(
          field.scopesSecret === true,
        );
      }
    }
    // SMTP's host and user, at least: moving either moves where the password goes.
    expect(scoping).toBeGreaterThanOrEqual(2);
  });

  it("🔴 F-146.1: the published expression and the save agree on one value, both ways", async () => {
    const admin = await asAdminWithCapability(app, MANAGE as never);
    const catalogue = (
      await app.inject({
        method: "GET",
        url: "/admin/notifications/providers",
        headers: { cookie: admin.cookie! },
      })
    ).json();
    const sms = catalogue.channels
      .flatMap((c: { providers: unknown[] }) => c.providers)
      .find((p: { type: string }) => p.type === "SMS_TWILIO");
    const sid = sms.configFields.find((f: { name: string }) => f.name === "accountSid");
    const client = new RegExp(sid.pattern);
    for (const [value, ok] of [
      [SID, true],
      ["AC1", false],
    ] as const) {
      expect(client.test(value)).toBe(ok);
      const res = await app.inject({
        method: "POST",
        url: BASE,
        headers: { cookie: admin.cookie! },
        payload: {
          name: `t-${value.length}`,
          type: "SMS_TWILIO",
          config: { accountSid: value, authToken: "t", fromNumber: "+14155550100" },
        },
      });
      if (ok) expect(res.statusCode).toBe(201);
      else expectFieldValidationError(res, "accountSid");
    }
  });
});

describe("PATCH /admin/notifications/channels/{id} — #146: clearing an optional field", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    await setFeature("sms_notifications", true);
  });

  async function channelWithCurrency(cookie: string) {
    const res = await app.inject({
      method: "POST",
      url: BASE,
      headers: { cookie },
      payload: {
        name: "twilio",
        type: "SMS_TWILIO",
        config: {
          accountSid: SID,
          authToken: "t",
          fromNumber: "+14155550100",
          currencyCode: "EUR",
        },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as { id: string };
  }

  for (const cleared of [null, ""] as const) {
    it(`🔴 F-146.2: ${JSON.stringify(cleared)} clears an optional field that has a format`, async () => {
      const admin = await asAdminWithCapability(app, MANAGE as never);
      const channel = await channelWithCurrency(admin.cookie!);
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: admin.cookie! },
        payload: { config: { currencyCode: cleared } },
      });
      expect(res.statusCode).toBe(200);
      const row = await prisma.notificationChannel.findUniqueOrThrow({ where: { id: channel.id } });
      const config = row.config as Record<string, unknown>;
      expect(config.currencyCode).toBeUndefined();
      // The rest of the config stays.
      expect(config.accountSid).toBe(SID);
    });
  }

  it("F-146.2: a required field is not clearable, and the refusal says it is required", async () => {
    const admin = await asAdminWithCapability(app, MANAGE as never);
    const channel = await channelWithCurrency(admin.cookie!);
    const res = await app.inject({
      method: "PATCH",
      url: `${BASE}/${channel.id}`,
      headers: { cookie: admin.cookie! },
      payload: { config: { fromNumber: null } },
    });
    const envelope = expectFieldValidationError(res, "fromNumber");
    expect(envelope.details?.fields).toEqual({ fromNumber: "This field is required." });
  });
});
