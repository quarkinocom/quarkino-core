import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InjectBody } from "../helpers/http.js";
import type { FastifyInstance } from "fastify";

/**
 * M27 T27.12 — the full i18n request cycle proven end-to-end: the SAME request
 * answered in `fa` vs `en` differs only in language (identical `error.code`,
 * status, and `details.fields` KEYS), `Content-Language` is set correctly, a
 * sign-up captures the negotiated locale, and the `en-XA` pseudo-locale brackets
 * every catalog-resolved string (the "nothing hardcoded" safety net).
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

let ipCounter = 0;
const nextIp = () => `198.51.100.${(ipCounter++ % 250) + 1}`;

describe("i18n request cycle — fa vs en control + pseudo-locale (M27 T27.12)", () => {
  let app: FastifyInstance;

  const login = (locale: string | null, body: InjectBody) =>
    app.inject({
      method: "POST",
      url: locale ? `/admin/auth/login?locale=${locale}` : "/admin/auth/login",
      payload: body,
      remoteAddress: nextIp(),
    });

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("localizes a domain error (401) in fa vs en — same code + status, different language", async () => {
    const creds = { email: "nobody@example.test", password: "wrong-password" };
    const fa = await login("fa", creds);
    const en = await login("en", creds);

    expect(fa.statusCode).toBe(401);
    expect(en.statusCode).toBe(401);
    // Same machine-readable code; only the human message differs by language.
    expect(fa.json().error.code).toBe(en.json().error.code);
    expect(fa.json().error.message).not.toBe(en.json().error.message);
    expect(en.json().error.message).toBe("Invalid email or password.");
    expect(fa.json().error.message).toBe("ایمیل یا رمز عبور نادرست است.");
    expect(fa.headers["content-language"]).toBe("fa");
    expect(en.headers["content-language"]).toBe("en");
    expect(String(fa.headers["vary"] ?? "")).toMatch(/Accept-Language/i);
  });

  it("localizes a validation error (400) — identical details.fields KEYS, localized values", async () => {
    const badBody = { email: "not-an-email" }; // missing password + bad email format
    const fa = await login("fa", badBody);
    const en = await login("en", badBody);

    expect(fa.statusCode).toBe(400);
    expect(en.statusCode).toBe(400);
    expect(fa.json().error.code).toBe("REQUEST_VALIDATION");
    const faFields = Object.keys(fa.json().error.details.fields).sort();
    const enFields = Object.keys(en.json().error.details.fields).sort();
    expect(faFields).toEqual(enFields); // same field identifiers
    expect(faFields.length).toBeGreaterThan(0);
    // At least one field's message is actually different (localized).
    const differs = faFields.some(
      (f) => fa.json().error.details.fields[f] !== en.json().error.details.fields[f],
    );
    expect(differs).toBe(true);
    expect(fa.headers["content-language"]).toBe("fa");
  });

  it("the en-XA pseudo-locale brackets every catalog-resolved string (hardcoded-leak net)", async () => {
    const res = await login("en-XA", { email: "nobody@example.test", password: "wrong-password" });
    expect(res.statusCode).toBe(401);
    // A keyed message routes through the catalog → bracketed + accented.
    expect(res.json().error.message).toMatch(/^\[!!.*!!\]$/);
    expect(res.headers["content-language"]).toBe("en-XA");

    // Validation field messages are catalog-resolved too → all bracketed.
    const val = await login("en-XA", { email: "bad" });
    const fields = val.json().error.details.fields as Record<string, string>;
    for (const message of Object.values(fields)) {
      expect(message).toMatch(/^\[!!.*!!\]$/);
    }
  });

  it("a sign-up captures the negotiated fa locale (control: en)", async () => {
    const faEmail = `fa-${Math.random().toString(36).slice(2)}@example.test`;
    const enEmail = `en-${Math.random().toString(36).slice(2)}@example.test`;

    async function signup(email: string, acceptLanguage: string) {
      const ip = nextIp();
      await app.inject({
        method: "POST",
        url: "/auth/otp/request",
        payload: { email },
        headers: { "accept-language": acceptLanguage },
        remoteAddress: ip,
      });
      const code = (
        mockNotify.notify.mock.calls.filter((c) => c[0] === "auth.otp_code").at(-1)?.[1] as {
          code?: string;
        }
      )?.code;
      const res = await app.inject({
        method: "POST",
        url: "/auth/otp/verify",
        payload: { email, code },
        headers: { "accept-language": acceptLanguage },
        remoteAddress: ip,
      });
      return res;
    }

    const faRes = await signup(faEmail, "fa");
    expect(faRes.statusCode).toBe(200);
    // The OTP email was pinned to fa (locale-at-send, T27.11).
    expect(
      mockNotify.notify.mock.calls.some((c) => c[0] === "auth.otp_code" && c[2]?.locale === "fa"),
    ).toBe(true);
    expect((await prisma.user.findUnique({ where: { email: faEmail } }))?.locale).toBe("fa");

    mockNotify.notify.mockClear();
    await signup(enEmail, "en");
    expect((await prisma.user.findUnique({ where: { email: enEmail } }))?.locale).toBe("en");
  });
});
