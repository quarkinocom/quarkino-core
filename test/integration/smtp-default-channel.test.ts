import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";

/**
 * The default SMTP channel can send (found in M71 T71.3).
 *
 * M41 renamed the SMTP config's `pass` to `password`, and the provider reads
 * only `password`. The seed kept writing `pass`, so a default channel seeded
 * from `SMTP_*` refused every send with `smtp_config_incomplete`, and a
 * re-seed broke a migrated one again. Nothing failed: no test sent through
 * the channel the seed makes. This does, through the provider's own parser,
 * with nodemailer standing in for the network. The migration that repaired
 * channels already written with the old key went at the squash (M73 T73.6,
 * D73.6): a fresh install never has one.
 */

const { createTransportMock } = vi.hoisted(() => ({
  createTransportMock: vi.fn((_options: Record<string, unknown>) => ({
    sendMail: vi.fn(async () => ({ messageId: "test" })),
    verify: vi.fn(async () => true),
  })),
}));
vi.mock("nodemailer", () => ({ createTransport: createTransportMock }));

const { smtpProvider } =
  await import("../../src/services/notifications/providers/smtp.provider.js");
const { defaultNotificationChannel } =
  await import("../../src/services/notifications/reference-data.js");
const { logger } = await import("../../src/lib/logger.js");
const { syncReference } = await import("../helpers/reference.js");

const PASSWORD = "the-relay-password";

async function sendThrough(config: unknown): Promise<string> {
  createTransportMock.mockClear();
  await smtpProvider.send(config, {
    shape: "email",
    to: "someone@example.com",
    subject: "A subject",
    html: "<p>A body</p>",
    text: "A body",
  });
  const options = createTransportMock.mock.calls[0]![0] as { auth: { pass: string } };
  return options.auth.pass;
}

beforeEach(async () => {
  await resetDatabase();
  vi.stubEnv("SMTP_HOST", "smtp.example.com");
  vi.stubEnv("SMTP_USER", "mailer@example.com");
  vi.stubEnv("SMTP_PASS", PASSWORD);
  vi.stubEnv("EMAIL_FROM", "orders@example.com");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the default SMTP channel", () => {
  it("is seeded with the key the provider reads, and sends", async () => {
    await syncReference(defaultNotificationChannel);
    const channel = await prisma.notificationChannel.findUniqueOrThrow({
      where: { name: "Default SMTP" },
    });
    const config = channel.config as Record<string, unknown>;
    expect(config).not.toHaveProperty("pass");
    expect(config.password).not.toBe(PASSWORD);
    expect(await sendThrough(config)).toBe(PASSWORD);
  });

  it("🔴 says by name which variable is empty, and still makes the channel (#1464)", async () => {
    vi.stubEnv("SMTP_USER", "");
    const warn = vi.spyOn(logger, "warn");
    try {
      await syncReference(defaultNotificationChannel);
      const named = warn.mock.calls.map(([fields]) => (fields as { variable?: string }).variable);
      expect(named).toEqual(["SMTP_USER"]);
    } finally {
      warn.mockRestore();
    }
    expect(await prisma.notificationChannel.count({ where: { name: "Default SMTP" } })).toBe(1);
  });
});
