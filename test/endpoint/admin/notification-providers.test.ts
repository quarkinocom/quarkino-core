import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { setFeature } = await import("../../helpers/features.js");
const { expectError } = await import("../../helpers/contract.js");
const { registeredProviders } =
  await import("../../../src/services/notifications/providers/registry.js");

/**
 * The catalogue of notification providers (#135): which providers each channel
 * kind has and what each is configured with, so a form can be drawn from the
 * server.
 *   GET /admin/notifications/providers → docs/endpoints/scenarios/admin-notifications/GET_admin_notifications_providers.md
 */
interface Field {
  name: string;
  labelKey: string;
  kind: string;
  required: boolean;
  secret: boolean;
  min?: number;
  max?: number;
  options?: string[];
  pattern?: string;
  default?: string | number | boolean;
  multiline?: boolean;
  currencyKey?: string;
}
interface Provider {
  type: string;
  labelKey: string | null;
  localizedLabel: string;
  configFields: Field[];
}
interface Limits {
  bodyMaxChars: number | null;
  smsParts: {
    gsm7: { single: number; each: number };
    ucs2: { single: number; each: number };
  } | null;
  buttonsMax: number | null;
  buttonDataMaxBytes: number | null;
}
interface Catalogue {
  channels: { kind: string; limits: Limits; featureOff: string | null; providers: Provider[] }[];
}

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

const URL = "/admin/notifications/providers";
const get = (cookie?: string) =>
  app.inject({ method: "GET", url: URL, ...(cookie ? { headers: { cookie } } : {}) });

async function catalogue(): Promise<Catalogue> {
  const res = await get((await asAdmin(app)).cookie);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}
const field = (c: Catalogue, type: string, name: string): Field => {
  const provider = c.channels.flatMap((ch) => ch.providers).find((p) => p.type === type);
  const found = provider?.configFields.find((f) => f.name === name);
  if (!found) throw new Error(`${type}.${name} is not in the catalogue`);
  return found;
};

describe("GET /admin/notifications/providers — #135: the provider catalogue", () => {
  it("🔴 #155: publishes each channel's limits, read from the constants the code enforces", async () => {
    const { SMS_BODY_BUDGET, CHAT_MAX_BUTTONS, CHAT_BUTTON_DATA_MAX_BYTES } =
      await import("../../../src/services/notifications/render/contracts.js");
    const { SMS_PART_LIMITS } = await import("../../../src/services/notifications/sms-parts.js");
    const c = await catalogue();
    const limits = (kind: string) => c.channels.find((ch) => ch.kind === kind)?.limits;
    expect(limits("sms")).toEqual({
      bodyMaxChars: SMS_BODY_BUDGET,
      smsParts: SMS_PART_LIMITS,
      buttonsMax: null,
      buttonDataMaxBytes: null,
    });
    // A kind with no provider on this instance is left out of the catalogue
    // (chat comes with a module), so its limits are read from the function.
    const { channelLimits } =
      await import("../../../src/services/notifications/providers/catalogue.js");
    expect(limits("chat") ?? channelLimits("chat")).toEqual({
      bodyMaxChars: null,
      smsParts: null,
      buttonsMax: CHAT_MAX_BUTTONS,
      buttonDataMaxBytes: CHAT_BUTTON_DATA_MAX_BYTES,
    });
    // No enforced limit: null, never a guess.
    for (const kind of ["email", "push", "inbox"]) {
      const l = limits(kind);
      if (l)
        expect(l).toEqual({
          bodyMaxChars: null,
          smsParts: null,
          buttonsMax: null,
          buttonDataMaxBytes: null,
        });
    }
  });

  it("🔴 #135: lists every registered provider under its channel kind", async () => {
    const c = await catalogue();
    const listed = c.channels.flatMap((ch) => ch.providers.map((p) => p.type)).sort();
    expect(listed).toEqual(
      registeredProviders()
        .map((p) => p.type)
        .sort(),
    );
    expect(c.channels.find((ch) => ch.kind === "email")?.providers.map((p) => p.type)).toContain(
      "EMAIL_SMTP",
    );
    expect(c.channels.map((ch) => ch.kind)).toEqual(expect.arrayContaining(["email", "sms"]));
  });

  it("#210: names each provider in the reader's language, and says what stops its kind", async () => {
    const { cookie } = await asAdmin(app);
    const read = async (locale: string) =>
      (
        await app.inject({
          method: "GET",
          url: URL,
          headers: { cookie, "accept-language": locale },
        })
      ).json<Catalogue>().channels;
    const en = await read("en");
    const fa = await read("fa");
    for (const [i, channel] of en.entries()) {
      for (const [j, provider] of channel.providers.entries()) {
        expect(provider.labelKey, provider.type).toBeTypeOf("string");
        expect(provider.localizedLabel).not.toBe(provider.type);
        expect(fa[i]!.providers[j]!.localizedLabel, provider.type).toMatch(/[\u0600-\u06FF]/);
      }
    }
    const off = (kind: string) => en.find((ch) => ch.kind === kind)?.featureOff;
    expect(off("inbox")).toBeNull();
    expect(off("sms")).toBe("sms_notifications");
    await setFeature("sms_notifications", true);
    expect((await read("en")).find((ch) => ch.kind === "sms")?.featureOff).toBeNull();
  });

  it("🔴 #135: a field says its kind, whether it is required and secret, and its range", async () => {
    const c = await catalogue();
    expect(field(c, "EMAIL_SMTP", "port")).toMatchObject({
      kind: "number",
      required: true,
      secret: false,
      min: 1,
      max: 65535,
    });
    expect(field(c, "EMAIL_SMTP", "password")).toMatchObject({ kind: "secret", secret: true });
    expect(field(c, "EMAIL_SMTP", "host")).toMatchObject({ kind: "text", secret: false });
    expect(field(c, "SMS_TWILIO", "authToken")).toMatchObject({ kind: "secret", secret: true });
    expect(field(c, "SMS_TWILIO", "accountSid").pattern).toBeTypeOf("string");
    expect(field(c, "SMS_TWILIO", "pricePerMessageMinor")).toMatchObject({
      kind: "number",
      required: false,
      min: 0,
    });
  });

  it("#135: every field of every provider carries a label key and the typed flags", async () => {
    const c = await catalogue();
    for (const provider of c.channels.flatMap((ch) => ch.providers)) {
      for (const f of provider.configFields) {
        expect(f.labelKey, `${provider.type}.${f.name}`).toMatch(/^[a-z_]+\.[a-z_.]+$/);
        expect(typeof f.required).toBe("boolean");
        expect(typeof f.secret).toBe("boolean");
        expect(f.secret === (f.kind === "secret"), `${provider.type}.${f.name}`).toBe(true);
      }
    }
  });

  it("#135: the same declaration is served by a channel's own read, with the same ranges", async () => {
    const admin = await asAdmin(app);
    const created = await app.inject({
      method: "POST",
      url: "/admin/notifications/channels",
      headers: { cookie: admin.cookie },
      payload: {
        name: "Mail",
        type: "EMAIL_SMTP",
        config: {
          host: "smtp.example.com",
          port: 587,
          user: "u",
          password: "p",
          fromEmail: "a@example.com",
        },
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const port = (created.json().configFields as Field[]).find((f) => f.name === "port");
    expect(port).toMatchObject({ kind: "number", min: 1, max: 65535 });
  });

  it("🔴 #135: a range is enforced as well as described: port 70000 is a 422 naming the field", async () => {
    const admin = await asAdmin(app);
    const res = await app.inject({
      method: "POST",
      url: "/admin/notifications/channels",
      headers: { cookie: admin.cookie },
      payload: {
        name: "Mail",
        type: "EMAIL_SMTP",
        config: {
          host: "smtp.example.com",
          port: 70000,
          user: "u",
          password: "p",
          fromEmail: "a@example.com",
        },
      },
    });
    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("port");
  });

  it("#135: no secret value is in the catalogue: declarations only", async () => {
    const res = await get((await asAdmin(app)).cookie);
    expect(res.body).not.toMatch(/"value"/);
    const fields = (res.json() as Catalogue).channels
      .flatMap((ch) => ch.providers)
      .flatMap((p) => p.configFields);
    expect(fields.filter((f) => f.default !== undefined && f.secret)).toEqual([]);
  });

  it("🔴 S8 a form is told what to start with, what is money and what has several lines (#222)", async () => {
    const c = await catalogue();
    expect(field(c, "EMAIL_SMTP", "port").default).toBe(587);
    for (const type of ["SMS_TWILIO", "SMS_IPPANEL"]) {
      const price = field(c, type, "pricePerMessageMinor");
      expect(price).toMatchObject({ default: 0, currencyKey: "currencyCode" });
      expect(field(c, type, price.currencyKey!).default).toMatch(/^[A-Z]{3}$/);
    }
    expect(field(c, "PUSH_FCM", "privateKey")).toMatchObject({ kind: "secret", multiline: true });
    // Said only where it is declared.
    expect(field(c, "EMAIL_SMTP", "host")).not.toHaveProperty("default");
    expect(field(c, "EMAIL_SMTP", "host")).not.toHaveProperty("multiline");
  });

  it("#135: refuses a guest (401) and a customer (403)", async () => {
    expect((await get()).statusCode).toBe(401);
    expect((await get((await asUser(app)).cookie)).statusCode).toBe(403);
  });
});
