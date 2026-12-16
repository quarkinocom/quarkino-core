import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const providerMock = vi.hoisted(() => ({
  // Typed to the real `NotificationProvider.send(config, message)`. Declared
  // with no parameters, vitest recorded the calls as the empty tuple `[]` and
  // reading the message argument was unwriteable (#543).
  send: vi.fn<(config: unknown, message: unknown) => Promise<void>>(),
  verify: vi.fn<(config: unknown) => Promise<void>>(),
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
const { decryptSecret } = await import("../../src/lib/crypto/secret-box.js");

const smtp = (over: Record<string, unknown> = {}) => ({
  host: "smtp.example.com",
  port: 587,
  user: "mailer",
  password: "s3cr3t-pass",
  fromEmail: "no-reply@example.test",
  ...over,
});

describe("admin notification channels (M11 T11.1)", () => {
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
    providerMock.verify.mockClear();
    providerMock.verify.mockResolvedValue(undefined);
    const admin = await prisma.user.create({
      data: { email: "sa@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });

  async function create(body: Record<string, unknown>) {
    return app.inject({
      method: "POST",
      url: "/admin/notifications/channels",
      headers: H(),
      payload: body,
    });
  }

  it("stores the secret encrypted and masks it on read", async () => {
    const res = await create({ name: "SMTP orders", type: "EMAIL_SMTP", config: smtp() });
    expect(res.statusCode).toBe(201);
    const id = res.json().id;

    // Response masks the secret and never leaks it.
    // Still `hasPassword`, but for a different reason than before: since M41
    // T41.1b the masked read is GENERATED from the plugin's declared config
    // schema, so the flag for a secret field is `has<Field>`. The field is
    // called `password`, and it is called that BECAUSE the derivation reads it
    // — the alternative was an exception in generic code producing `hasPass`.
    expect(res.json().config).toMatchObject({ host: "smtp.example.com", hasPassword: true });
    expect(JSON.stringify(res.json())).not.toContain("s3cr3t-pass");

    // DB stores ciphertext, not plaintext — and it decrypts back.
    const row = await prisma.notificationChannel.findUnique({ where: { id } });
    const stored = row!.config as { password: string };
    expect(stored.password).not.toBe("s3cr3t-pass");
    expect(decryptSecret(stored.password)).toBe("s3cr3t-pass");

    // GET also masks.
    const get = await app.inject({
      method: "GET",
      url: `/admin/notifications/channels/${id}`,
      headers: H(),
    });
    expect(get.json().config.hasPassword).toBe(true);
    expect(JSON.stringify(get.json())).not.toContain("s3cr3t-pass");
  });

  it("keeps the stored password when config is updated without a new pass", async () => {
    const id = (await create({ name: "c1", type: "EMAIL_SMTP", config: smtp() })).json().id;
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/notifications/channels/${id}`,
      headers: H(),
      payload: {
        config: { host: "smtp2.example.com", port: 465, user: "u2", fromEmail: "x@y.co" },
      },
    });
    expect(res.statusCode).toBe(200);
    const row = await prisma.notificationChannel.findUnique({ where: { id } });
    expect(decryptSecret((row!.config as { password: string }).password)).toBe("s3cr3t-pass");
  });

  it("demotes the previous default of the same type", async () => {
    const a = (
      await create({ name: "a", type: "EMAIL_SMTP", config: smtp(), isDefault: true })
    ).json();
    const b = (
      await create({ name: "b", type: "EMAIL_SMTP", config: smtp(), isDefault: true })
    ).json();
    const rowA = await prisma.notificationChannel.findUnique({ where: { id: a.id } });
    const rowB = await prisma.notificationChannel.findUnique({ where: { id: b.id } });
    expect(rowA?.isDefault).toBe(false);
    expect(rowB?.isDefault).toBe(true);
  });

  it("verify returns ok on success and a safe failure on error", async () => {
    const id = (await create({ name: "v", type: "EMAIL_SMTP", config: smtp() })).json().id;
    const ok = await app.inject({
      method: "POST",
      url: `/admin/notifications/channels/${id}/verify`,
      headers: H(),
    });
    // `blockedBy: null` is the positive half of #931: the provider was actually
    // called, as opposed to a switch refusing to try.
    expect(ok.json()).toEqual({ ok: true, blockedBy: null });

    providerMock.verify.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    const bad = await app.inject({
      method: "POST",
      url: `/admin/notifications/channels/${id}/verify`,
      headers: H(),
    });
    expect(bad.json().ok).toBe(false);
    // 🔒 The provider's own words are not in the body any more (#917). Node
    // carries this failure in `code` and nothing in the text, which is why the
    // classifier reads more than `message`.
    expect(bad.body).not.toContain("ECONNREFUSED");
    expect(bad.json().reason).toBe("connection");
    expect(bad.json().correlationId).toBeTruthy();
  });

  it("test-send delivers to the acting admin via the provider", async () => {
    const id = (await create({ name: "t", type: "EMAIL_SMTP", config: smtp() })).json().id;
    const res = await app.inject({
      method: "POST",
      url: `/admin/notifications/channels/${id}/test`,
      headers: H(),
    });
    // `blockedBy: null` is the positive half of #931: the provider was actually
    // called, as opposed to a switch refusing to try.
    expect(res.json()).toEqual({ ok: true, blockedBy: null });
    expect(providerMock.send).toHaveBeenCalledOnce();
    const [, message] = providerMock.send.mock.calls[0]!;
    expect(message).toMatchObject({ to: "sa@x.com" });
  });

  it("deletes a default channel nothing enabled needs, and audits mutations (#919)", async () => {
    // This asserted 409, on the old `isDefault` guard. That guard protected a
    // FLAG, and `PATCH` clears a flag: demote, then delete. The guard is on
    // REACHABILITY now, so a default channel no enabled event routes to is an
    // ordinary channel and deletes — see the endpoint suite for the case that
    // IS refused, and for the `PATCH`-then-`DELETE` sequence.
    const id = (
      await create({ name: "d", type: "EMAIL_SMTP", config: smtp(), isDefault: true })
    ).json().id;
    const del = await app.inject({
      method: "DELETE",
      url: `/admin/notifications/channels/${id}`,
      headers: H(),
    });
    expect(del.statusCode).toBe(204);

    const audits = await prisma.auditLog.findMany({
      where: { targetType: "notification_channel" },
    });
    expect(audits.some((a) => a.action === "notification_channel.create")).toBe(true);
  });

  it("guards the surface: 401 without a token, 403 for an admin lacking the capability", async () => {
    expect(
      (await app.inject({ method: "GET", url: "/admin/notifications/channels" })).statusCode,
    ).toBe(401);

    const editor = await prisma.user.create({
      data: { email: "ed@x.com", role: "ADMIN" },
    });
    await giveSystemRole(editor.id, "editor");
    const edCookie = `access_token=${app.jwt.sign({ userId: editor.id })}`;
    const res = await app.inject({
      method: "GET",
      url: "/admin/notifications/channels",
      headers: { cookie: edCookie },
    });
    expect(res.statusCode).toBe(403);
  });

  it("rejects a duplicate channel name (409)", async () => {
    await create({ name: "dupe", type: "EMAIL_SMTP", config: smtp() });
    const res = await create({ name: "dupe", type: "EMAIL_SMTP", config: smtp() });
    expect(res.statusCode).toBe(409);
  });
});
