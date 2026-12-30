import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * Who the message says it is from, per locale (M51 T51.6a, #350).
 *
 * A shop sending in two languages sends from one identity, so half its
 * recipients get a sender name in a language they do not read — and the sender
 * name is the first thing anybody reads.
 *
 * What is tested is the configuration-time half, because that is where #350's
 * security criterion lives: a sender id that is one character too long fails
 * every send it is ever used for, and finding that out at send time means
 * finding it out from a delivery log.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  notificationReminderQueue: { add: vi.fn(), upsertJobScheduler: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
  scheduleNotificationReminders: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { createChannelForAdmin, updateChannelForAdmin, getChannelForAdmin } =
  await import("../../src/services/notifications/channel-admin.service.js");
const { identityForLocale } = await import("../../src/services/notifications/channels/identity.js");
const { encodeDisplayName } =
  await import("../../src/services/notifications/providers/smtp.provider.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

beforeEach(async () => {
  await resetDatabase();
  // An SMS channel is only offered while SMS is on (M72 T72.9).
  await setFeature("sms_notifications", true);
  vi.clearAllMocks();
});

const smtp = (identities?: Record<string, Record<string, string>>) => ({
  name: "SMTP · default",
  type: "EMAIL_SMTP" as const,
  config: {
    host: "smtp.test",
    port: 587,
    user: "u",
    password: "p",
    fromEmail: "hello@shop.test",
    fromName: "The Shop",
    ...(identities === undefined ? {} : { identities }),
  },
});

const sms = (identities?: Record<string, Record<string, string>>) => ({
  name: "Twilio",
  type: "SMS_TWILIO" as const,
  config: {
    accountSid: "AC00000000000000000000000000000001",
    authToken: "tok",
    fromNumber: "+15005550006",
    pricePerMessageMinor: 7,
    currencyCode: "EUR",
    ...(identities === undefined ? {} : { identities }),
  },
});

describe("the identity a recipient sees (AC1, AC2, AC6)", () => {
  it("uses the locale's identity when there is one", async () => {
    const channel = await createChannelForAdmin(smtp({ fa: { fromName: "فروشگاه" } }));
    const stored = await prisma.notificationChannel.findUniqueOrThrow({
      where: { id: channel.id },
    });

    const applied = identityForLocale("EMAIL_SMTP", stored.config, "fa") as Record<string, unknown>;
    expect(applied.fromName).toBe("فروشگاه");
    // And nothing else moved: an override replaces one field, not the config.
    expect(applied.fromEmail).toBe("hello@shop.test");
    expect(applied.host).toBe("smtp.test");
  });

  it("falls back to the channel's own identity, and the send is not refused (AC2)", async () => {
    const channel = await createChannelForAdmin(smtp({ fa: { fromName: "فروشگاه" } }));
    const stored = await prisma.notificationChannel.findUniqueOrThrow({
      where: { id: channel.id },
    });

    const applied = identityForLocale("EMAIL_SMTP", stored.config, "de") as Record<string, unknown>;
    expect(applied.fromName).toBe("The Shop");
  });

  it("takes a locale nobody had heard of when the channel was made (AC6)", async () => {
    // No migration, no enum, no list to keep in step: a locale is a KEY.
    const channel = await createChannelForAdmin(smtp({ "pt-BR": { fromName: "A Loja" } }));
    const stored = await prisma.notificationChannel.findUniqueOrThrow({
      where: { id: channel.id },
    });
    expect(
      (identityForLocale("EMAIL_SMTP", stored.config, "pt-BR") as Record<string, unknown>).fromName,
    ).toBe("A Loja");
  });

  it("ignores a stored override of a field that is not part of the identity", async () => {
    // Written by hand, or left behind by a provider that changed. The write
    // path refuses it; this is what makes a row that got past it harmless
    // rather than a way to set any config field per locale.
    const channel = await createChannelForAdmin(smtp());
    await prisma.notificationChannel.update({
      where: { id: channel.id },
      data: {
        config: { ...(smtp().config as object), identities: { fa: { host: "evil.test" } } },
      },
    });
    const stored = await prisma.notificationChannel.findUniqueOrThrow({
      where: { id: channel.id },
    });
    expect(
      (identityForLocale("EMAIL_SMTP", stored.config, "fa") as Record<string, unknown>).host,
    ).toBe("smtp.test");
  });
});

describe("🔒 refused when it is SAVED, not when it is sent (AC3)", () => {
  /** The FIELDS a refusal names — never a value, which would be a credential. */
  const named = (err: unknown) =>
    (err as { messageParams?: { fields?: string } })?.messageParams?.fields ?? "";

  it("refuses an over-length SMS sender id, naming the locale and the field", async () => {
    const err = await createChannelForAdmin(sms({ fa: { fromNumber: "TWELVECHARSX" } })).catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(Error);
    expect(named(err)).toBe("identities.fa.fromNumber");
    // Nothing was written: a config that would fail every send does not exist.
    expect(await prisma.notificationChannel.count()).toBe(0);
  });

  it("refuses a numeric-only sender id, which carriers read as a number", async () => {
    const err = await createChannelForAdmin(sms({ fa: { fromNumber: "12345" } })).catch(
      (e: unknown) => e,
    );
    expect(named(err)).toBe("identities.fa.fromNumber");
  });

  it("accepts an alphanumeric sender id, and an E.164 number, in the same map", async () => {
    const channel = await createChannelForAdmin(
      sms({ fa: { fromNumber: "Shop" }, en: { fromNumber: "+15005550007" } }),
    );
    const config = (await getChannelForAdmin(channel.id)).config as {
      identities: Record<string, Record<string, string>>;
    };
    expect(config.identities).toEqual({
      fa: { fromNumber: "Shop" },
      en: { fromNumber: "+15005550007" },
    });
  });

  it("refuses an override of a field the provider does not call an identity", async () => {
    const err = await createChannelForAdmin(sms({ fa: { accountSid: "ACdeadbeef" } })).catch(
      (e: unknown) => e,
    );
    expect(named(err)).toBe("identities.fa.accountSid");
  });

  it("refuses a key that is not a locale", async () => {
    const err = await createChannelForAdmin(smtp({ "../../etc": { fromName: "x" } })).catch(
      (e: unknown) => e,
    );
    expect(named(err)).toBe("identities.../../etc");
  });
});

describe("🔒 an identity is not a credential (AC5, AC7)", () => {
  it("reads back in the clear, beside the masked secrets", async () => {
    const channel = await createChannelForAdmin(smtp({ fa: { fromName: "فروشگاه" } }));
    const dto = await getChannelForAdmin(channel.id);
    const config = dto.config as Record<string, unknown>;

    // The identity is readable and editable; the password is neither.
    expect(config.identities).toEqual({ fa: { fromName: "فروشگاه" } });
    expect(config.hasPassword).toBe(true);
    expect(config.password).toBeUndefined();
    // And the screen is told which fields it may localise.
    expect(dto.configFields.filter((field) => field.identity).map((field) => field.name)).toEqual([
      "fromEmail",
      "fromName",
      "replyTo",
    ]);
  });

  it("stores the identity as plain text, never through the secret box", async () => {
    const channel = await createChannelForAdmin(smtp({ fa: { fromName: "فروشگاه" } }));
    const stored = (
      await prisma.notificationChannel.findUniqueOrThrow({ where: { id: channel.id } })
    ).config as { identities: Record<string, Record<string, string>>; password: string };

    // The bytes on the row: the name is itself, the password is not.
    expect(stored.identities.fa!.fromName).toBe("فروشگاه");
    expect(stored.password).not.toBe("p");
  });

  it("clears an override when it is submitted empty", async () => {
    const channel = await createChannelForAdmin(smtp({ fa: { fromName: "فروشگاه" } }));
    await updateChannelForAdmin(
      channel.id,
      { config: { identities: { fa: { fromName: "" } } } },
      "en",
    );
    const config = (await getChannelForAdmin(channel.id)).config as {
      identities: Record<string, unknown>;
    };
    expect(config.identities).toEqual({ fa: {} });
  });
});

describe("🔒 the From header is bytes, not a string (AC4)", () => {
  it("encodes a Persian display name as an RFC 2047 encoded-word", () => {
    // The exact header bytes, not the string they render back to. A `From`
    // header is ASCII by protocol, and a Persian shop name put in it raw is
    // mangled or dropped by whichever relay is strictest — which nobody
    // reports, because it looks like the recipient's mail app.
    expect(encodeDisplayName("فروشگاه")).toBe("=?UTF-8?B?2YHYsdmI2LTar9in2Yc=?=");
    expect(Buffer.from("=?UTF-8?B?2YHYsdmI2LTar9in2Yc=?=", "ascii").toString("ascii")).toBe(
      encodeDisplayName("فروشگاه"),
    );
  });

  it("leaves a plain ASCII name alone, and quotes one that would end early", () => {
    expect(encodeDisplayName("The Shop")).toBe("The Shop");
    expect(encodeDisplayName("Shop, Ltd")).toBe('"Shop, Ltd"');
    expect(encodeDisplayName('He said "hi"')).toBe('"He said \\"hi\\""');
  });
});
