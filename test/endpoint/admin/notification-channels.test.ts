import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdminWithCapability, asGuest } from "../../helpers/actors.js";
import {
  expectError,
  expectFieldValidationError,
  expectValidationError,
} from "../../helpers/contract.js";
import { expectGone, expectPersisted, expectRowCount } from "../../helpers/round-trip.js";

/**
 * T30.59 — admin notification channels (#628).
 *
 * ## What this file deliberately does NOT test
 *
 * `test/integration/admin-notification-channels.test.ts` (M11 T11.1) already
 * proves eight rules about this surface, and a second test of one rule is two
 * tests that disagree the day the rule changes. Referenced, not repeated:
 *
 *  - the secret is stored as ciphertext and comes back as `hasPassword`;
 *  - a PATCH that omits the secret keeps the stored one;
 *  - creating a second default of a type demotes the first;
 *  - `/verify` answers `{ok:true}` on success;
 *  - `/test` delivers to the acting admin;
 *  - deleting THE default is a 409, and every mutation is audited;
 *  - a duplicate channel name is a 409;
 *  - the surface is 401 without a cookie and 403 for an admin lacking it.
 *
 * This file takes the parts that file does not reach: the per-endpoint
 * capability split (it checks one role against one route), the 404s, the
 * validation classes, masking at the LIST serialisation point, and the four
 * acceptance criteria the bundle adds — which is where the defects are.
 *
 * ## The double, and exactly what it is allowed to prove
 *
 * The provider registry is replaced wholesale, so no test here talks to an SMTP
 * server. That makes the double the weak point rather than the strength: a
 * double that cannot do what the real provider does will prove a property the
 * system does not have (the lesson from T30.55's durability scenario).
 *
 * Two scenarios below turn on what a provider's thrown error CONTAINS. The
 * double throws a message carrying config text, and the premise for that is not
 * assumed — `src/services/notifications/providers/smtp.provider.ts:229` calls
 * `transporter.verify()` and lets nodemailer's own error propagate untouched,
 * and nodemailer's auth failure message is the server's SMTP response verbatim.
 * The double stands in for that behaviour; it does not invent it. The SMS
 * provider is the counter-example and is cited where it matters.
 */

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const providerMock = vi.hoisted(() => ({
  send: vi.fn<(config: unknown, message: unknown) => Promise<void>>(),
  verify: vi.fn<(config: unknown) => Promise<void>>(),
}));

vi.mock("../../../src/services/notifications/providers/registry.js", () => {
  const provider = {
    type: "EMAIL_SMTP",
    kind: "email",
    renderContract: "email",
    // 🔴 This list is a COPY of `SMTP_CONFIG_FIELDS`, and a copy of a
    // declaration is a fake that outlives its seam: #918's guard reads
    // `scopesSecret` from the provider, and the scenario proving the guard read
    // this instead — so the declaration could be added to SMTP and the test
    // would still measure a provider that does not have it. The test at the
    // bottom of this file asserts the two agree; it is why the copy is
    // survivable rather than a second source of truth.
    configFields: [
      {
        name: "host",
        labelKey: "notification.config.smtp_host",
        type: "string",
        required: true,
        scopesSecret: true,
      },
      { name: "port", labelKey: "notification.config.smtp_port", type: "number", required: true },
      {
        name: "user",
        labelKey: "notification.config.smtp_user",
        type: "string",
        required: true,
        scopesSecret: true,
      },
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
      // 🔴 Added by the drift guard at the bottom of this file, on its first
      // run: the stand-in had been missing `replyTo` since the provider grew
      // it, and nothing noticed. That is what a copied declaration costs.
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

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { decryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { notify } = await import("../../../src/services/notifications/notify.js");
const { logger } = await import("../../../src/lib/logger.js");

const BASE = "/admin/notifications/channels";
const SECRET = "s3cr3t-pass";

const smtp = (over: Record<string, unknown> = {}) => ({
  host: "smtp.example.com",
  port: 587,
  user: "mailer",
  password: SECRET,
  fromEmail: "no-reply@example.test",
  ...over,
});

describe("admin notification channels (T30.59)", () => {
  let app: FastifyInstance;
  /**
   * The ONE capability behind all seven routes.
   *
   * The route file reads as a six-way split — `notifications.list`,
   * `.view`, `.create`, `.edit`, `.destroy`, `.process`, each named
   * separately on its route. Measured, every one of them resolves to the
   * single capability `notifications:manage`
   * (`src/services/authz/legacy-aliases.ts:242` expands it to resource
   * `notifications` with the MANAGE action set), and a role holds coarse
   * `RoleCapability` rows and nothing finer. So the split is expressive in
   * the routes and ungrantable in the model: there is no role that can list
   * channels without also being able to delete them. S7 below measures that
   * rather than leaving it as an impression from reading the routes.
   */
  const MANAGE = ["notifications:manage"] as const;
  /** An admin with a real capability that is not this one — an authenticated 403. */
  const OTHER = ["media:manage"] as const;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    providerMock.send.mockReset();
    providerMock.verify.mockReset();
    providerMock.send.mockResolvedValue(undefined);
    providerMock.verify.mockResolvedValue(undefined);
  });

  /**
   * An admin holding every notifications capability EXCEPT one.
   *
   * `asAdminWithCapability` and not `asAdmin`: `asAdmin(app, [cap])` resolves to
   * the least-privileged SYSTEM role that grants `cap`, and that role may hold
   * MORE — which turns a capability-boundary test into a test of whichever role
   * happened to match. Minting the exact set is the only way to attribute a 403
   * to the capability the scenario names.
   */
  const withAll = () => asAdminWithCapability(app, MANAGE as never);
  const without = (_capability: string) => asAdminWithCapability(app, OTHER as never);

  async function create(cookie: string, body: Record<string, unknown>) {
    return app.inject({ method: "POST", url: BASE, headers: { cookie }, payload: body });
  }

  /** A channel row, created through the endpoint so the stored shape is real. */
  async function makeChannel(cookie: string, over: Record<string, unknown> = {}) {
    const res = await create(cookie, {
      name: `ch-${Math.random().toString(36).slice(2, 8)}`,
      type: "EMAIL_SMTP",
      config: smtp(),
      ...over,
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; name: string };
  }

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET /admin/notifications/channels/ — the masked registry", () => {
    it("S1 200 — the list masks the secret at its own serialisation point", async () => {
      // The M11 file proves the mask on CREATE and on GET-by-id. The list is a
      // third place the same row is serialised, through `listChannelsForAdmin`
      // rather than `getChannelForAdmin`, and a mask that held in two places and
      // not the third is exactly the shape that ships.
      const admin = await withAll();
      await makeChannel(admin.cookie!, { name: "alpha" });
      await makeChannel(admin.cookie!, { name: "beta" });

      const res = await app.inject({
        method: "GET",
        url: BASE,
        headers: { cookie: admin.cookie! },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { channels: { name: string; config: Record<string, unknown> }[] };
      expect(body.channels.map((c) => c.name).sort()).toEqual(["alpha", "beta"]);
      for (const channel of body.channels) {
        expect(channel.config).toMatchObject({ host: "smtp.example.com", hasPassword: true });
        expect(channel.config.password).toBeUndefined();
      }
      // Over the WHOLE serialised body, not per-field: `maskedConfigSchema` is
      // `{type:"object", additionalProperties:true}`, so fast-json-stringify
      // strips nothing here and the projection is the only guard. A field-by-
      // field assertion would pass while an undeclared key carried the secret.
      expect(res.body).not.toContain(SECRET);
    });

    it("S2 200 — no channels is an empty list, not a 404", async () => {
      const admin = await withAll();
      const res = await app.inject({
        method: "GET",
        url: BASE,
        headers: { cookie: admin.cookie! },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ channels: [] });
    });

    it("S3 401 — no cookie", async () => {
      const res = await app.inject({ method: "GET", url: BASE, headers: {} });
      expect(res.statusCode).toBe(401);
      expect(asGuest().cookie).toBeUndefined();
    });

    it("S4 403 — an admin without `notifications:manage` (the capability behind `list`)", async () => {
      const admin = await without("notifications.list");
      const res = await app.inject({
        method: "GET",
        url: BASE,
        headers: { cookie: admin.cookie! },
      });
      expect(res.statusCode).toBe(403);
    });

    it("S5 200 — 🔴 the list is unbounded and its pagination exemption names the wrong registry (#920)", async () => {
      // Twelve rows, twelve back, no envelope. The endpoint is EXEMPT in
      // `test/endpoint/_meta/list-pagination-contract.test.ts` with the reason
      // "the notification channel registry, declared in code" — but a channel is
      // a row an operator creates through POST, which is why that endpoint
      // exists. What IS declared in code is `configFields`, the provider
      // registry, and it is nested INSIDE each channel. The reason is true about
      // the thing one level down from the thing it exempts.
      const admin = await withAll();
      for (let i = 0; i < 12; i += 1) await makeChannel(admin.cookie!, { name: `bulk-${i}` });

      const res = await app.inject({
        method: "GET",
        url: BASE,
        headers: { cookie: admin.cookie! },
      });
      const body = res.json() as { channels: unknown[]; meta?: unknown };
      expect(body.channels).toHaveLength(12);
      expect(body.meta).toBeUndefined();
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("POST /admin/notifications/channels/ — creating a config", () => {
    it("S6 201 — the round-trip: what came back is what was stored", async () => {
      const admin = await withAll();
      const res = await create(admin.cookie!, {
        name: "orders",
        type: "EMAIL_SMTP",
        config: smtp({ fromName: "Shop" }),
        destinationMatch: ["*"],
      });
      expect(res.statusCode).toBe(201);
      const created = res.json() as { id: string };

      const row = await expectPersisted(
        "notificationChannel",
        { id: created.id },
        { name: "orders", type: "EMAIL_SMTP", isActive: true, isDefault: false },
      );
      // `isActive` defaults to true and `isDefault` to false — a channel that
      // arrived switched off would be a config an operator has to find and
      // enable, and one that arrived default would silently demote theirs.
      expect((row as { destinationMatch: string[] }).destinationMatch).toEqual(["*"]);
      const stored = (row as { config: Record<string, string> }).config;
      expect(stored.password).not.toBe(SECRET);
      expect(decryptSecret(stored.password!)).toBe(SECRET);
    });

    it("S7 400 — a channel type with no registered provider is refused on write", async () => {
      // Refused here rather than saved and discovered on the first send: a row
      // whose type has no plugin cannot deliver anything, and the symptom would
      // be a silent skip months later.
      const admin = await withAll();
      const res = await create(admin.cookie!, {
        name: "ghost",
        type: "SMS_TWILIO",
        config: { accountSid: "AC1", authToken: "t" },
      });
      expect(res.statusCode).toBe(400);
      await expectRowCount("notificationChannel", {}, 0);
    });

    it("S8 422 — the config error names the offending FIELDS and never echoes a value", async () => {
      // The property under test is not that a bad port is refused; it is that
      // the refusal cannot become a way to read back what was submitted. An
      // error that quoted the offending input would quote the password the
      // moment a secret field is the one that fails.
      const admin = await withAll();
      const res = await create(admin.cookie!, {
        name: "bad",
        type: "EMAIL_SMTP",
        config: smtp({ port: "not-a-number" }),
      });
      // 422 and a `details.fields` map, not a 400 whose only pointer was the
      // field name spliced into a sentence (#1099, carried from W8.1). The
      // rebind refusal in the same function already answered this way; the
      // operator could not tell which half of one endpoint they had hit.
      const envelope = expectFieldValidationError(res, "port");
      expect(res.body).not.toContain(SECRET);
      expect(res.body).not.toContain("not-a-number");
      // The reason is per field, and it never quotes the value either.
      expect(envelope.details?.fields).toEqual({ port: "Invalid value." });
    });

    it("S8b 422 — every offending field at once, each with its own reason (#1099)", async () => {
      const admin = await withAll();
      const res = await create(admin.cookie!, {
        name: "bad-both",
        type: "EMAIL_SMTP",
        config: smtp({ port: "not-a-number", fromEmail: "" }),
      });
      // Two faults of DIFFERENT kinds in one submission. The pair is the point:
      // a required sweep that runs after the per-field loop sees an unmerged
      // value for both and would report both as missing, which is wrong for
      // exactly the field whose fault is known.
      expect(expectFieldValidationError(res).details?.fields).toEqual({
        port: "Invalid value.",
        fromEmail: "This field is required.",
      });
    });

    it("S9 400 — a destination prefix that is neither `*` nor a dialing code", async () => {
      const admin = await withAll();
      const res = await create(admin.cookie!, {
        name: "bad-match",
        type: "EMAIL_SMTP",
        config: smtp(),
        destinationMatch: ["europe"],
      });
      expect(res.statusCode).toBe(400);
      await expectRowCount("notificationChannel", {}, 0);
    });

    it("S10 400 — the body schema refuses a create with no name", async () => {
      const admin = await withAll();
      const res = await create(admin.cookie!, { type: "EMAIL_SMTP", config: smtp() });
      expectValidationError(res);
    });

    it("S11 403 — an admin without `notifications:manage` (the capability behind `create`)", async () => {
      const admin = await without("notifications.create");
      const res = await create(admin.cookie!, {
        name: "nope",
        type: "EMAIL_SMTP",
        config: smtp(),
      });
      expect(res.statusCode).toBe(403);
      await expectRowCount("notificationChannel", {}, 0);
    });

    it("S12 401 — no cookie, and nothing is written", async () => {
      const res = await app.inject({ method: "POST", url: BASE, payload: { name: "x" } });
      expect(res.statusCode).toBe(401);
      await expectRowCount("notificationChannel", {}, 0);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET /admin/notifications/channels/{id} — one config", () => {
    it("S1 200 — the declared schema comes back beside the masked config", async () => {
      // `configFields` is what makes the admin form generated rather than
      // authored. It is a DECLARATION, and the assertion that matters is that
      // the declaration carries no value: it says a password field exists and
      // is secret, never what the password is.
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!);
      const res = await app.inject({
        method: "GET",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: admin.cookie! },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        configFields: { name: string; secret?: boolean }[];
        config: Record<string, unknown>;
      };
      const password = body.configFields.find((f) => f.name === "password");
      expect(password).toMatchObject({ secret: true });
      expect(Object.values(password!)).not.toContain(SECRET);
      expect(body.config.hasPassword).toBe(true);
      // The load-bearing assertion, and NOT the `not.toContain(SECRET)` below
      // it. Measured by sabotage: a `maskConfig` changed to copy the secret
      // field straight through leaves this endpoint's body free of the string
      // `s3cr3t-pass`, because what is at rest is the SECRET-BOX BLOB — the
      // plaintext exists only in the request that set it and inside the
      // provider that decrypts it. A scenario that only searched the body for
      // the plaintext would stay green through a total failure of the mask.
      expect(body.config.password).toBeUndefined();
      expect(res.body).not.toContain(SECRET);
    });

    it("S2 404 — an id that is not a channel", async () => {
      const admin = await withAll();
      const res = await app.inject({
        method: "GET",
        url: `${BASE}/00000000-0000-4000-8000-000000000000`,
        headers: { cookie: admin.cookie! },
      });
      expectError(res, 404);
    });

    it("S3 403 — an admin without `notifications:manage` (the capability behind `view`)", async () => {
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!);
      const viewer = await without("notifications.view");
      const res = await app.inject({
        method: "GET",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: viewer.cookie! },
      });
      expect(res.statusCode).toBe(403);
    });

    it("S4 401 — no cookie", async () => {
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!);
      const res = await app.inject({ method: "GET", url: `${BASE}/${channel.id}` });
      expect(res.statusCode).toBe(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("PATCH /admin/notifications/channels/{id} — editing a config", () => {
    it("S1 200 — the round-trip: a renamed channel keeps its secret", async () => {
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!, { name: "before" });
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: admin.cookie! },
        payload: { name: "after" },
      });
      expect(res.statusCode).toBe(200);
      const row = await expectPersisted(
        "notificationChannel",
        { id: channel.id },
        { name: "after" },
      );
      expect(decryptSecret((row as { config: Record<string, string> }).config.password!)).toBe(
        SECRET,
      );
    });

    it("S2 409 — renaming onto another channel's name", async () => {
      const admin = await withAll();
      const a = await makeChannel(admin.cookie!, { name: "taken" });
      const b = await makeChannel(admin.cookie!, { name: "free" });
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${b.id}`,
        headers: { cookie: admin.cookie! },
        payload: { name: "taken" },
      });
      expectError(res, 409);
      await expectPersisted("notificationChannel", { id: b.id }, { name: "free" });
      await expectPersisted("notificationChannel", { id: a.id }, { name: "taken" });
    });

    it("S3 404 — an id that is not a channel", async () => {
      const admin = await withAll();
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/00000000-0000-4000-8000-000000000000`,
        headers: { cookie: admin.cookie! },
        payload: { name: "x" },
      });
      expectError(res, 404);
    });

    it("S4 403 — an admin without `notifications:manage` (the capability behind `edit`)", async () => {
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!, { name: "held" });
      const editor = await without("notifications.edit");
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: editor.cookie! },
        payload: { name: "moved" },
      });
      expect(res.statusCode).toBe(403);
      await expectPersisted("notificationChannel", { id: channel.id }, { name: "held" });
    });

    it("S5 422 — 🔒 the stored credential does not follow the host to a new one (#918)", async () => {
      // The mask makes the password unreadable through this API. This scenario
      // measures what that is worth. It used to measure the opposite: an admin
      // who could not READ the secret could still make the system HAND it to a
      // server they chose, because `host` is editable, the secret is preserved
      // across a PATCH that omits it, and `/verify` then opens an authenticated
      // connection to the new host. Two requests, and the mask was worth
      // nothing.
      //
      // Precondition, asserted rather than assumed: the secret really is
      // unreadable through the API. Keep it — without it the refusal below
      // could be green on a channel that never held a secret.
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!, { name: "victim" });
      const read = await app.inject({
        method: "GET",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: admin.cookie! },
      });
      expect((read.json() as { config: Record<string, unknown> }).config.password).toBeUndefined();
      expect(read.body).not.toContain(SECRET);

      const moved = await app.inject({
        method: "PATCH",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: admin.cookie! },
        payload: {
          config: {
            host: "collector.attacker.test",
            port: 587,
            user: "mailer",
            fromEmail: "no-reply@example.test",
          },
        },
      });
      const envelope = expectError(moved, 422);
      // The refusal names BOTH halves: the field that rebinds and the secret
      // that has to come with it. Naming only one leaves the operator guessing
      // which of the two the form is asking for.
      expect(envelope.details?.fields?.host).toBeTruthy();
      expect(envelope.details?.fields?.password).toBeTruthy();

      // 🔴 The refusal does not half-apply. `/verify` afterwards must reach the
      // STORED host — a guard that refuses the response and writes the row is
      // the same defect with an error page on top.
      await app.inject({
        method: "POST",
        url: `${BASE}/${channel.id}/verify`,
        headers: { cookie: admin.cookie! },
      });
      expect(providerMock.verify).toHaveBeenCalledOnce();
      const handed = providerMock.verify.mock.calls[0]![0] as Record<string, string>;
      expect(handed.host, "the rejected host must not have been stored").not.toBe(
        "collector.attacker.test",
      );
      expect(decryptSecret(handed.password!)).toBe(SECRET);
    });

    it("S5b 200 — 🔒 the host moves when the secret moves with it (#918)", async () => {
      // The legitimate case, and the one that decides whether this is a guard
      // or a wall: a relay migration is an ordinary operation, and it works in
      // one request when the operator supplies the credential they are
      // repointing.
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!, { name: "migrating" });

      const moved = await app.inject({
        method: "PATCH",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: admin.cookie! },
        payload: {
          config: {
            host: "relay.new-provider.test",
            port: 587,
            user: "mailer",
            password: "a-different-secret",
            fromEmail: "no-reply@example.test",
          },
        },
      });
      expect(moved.statusCode).toBe(200);

      await app.inject({
        method: "POST",
        url: `${BASE}/${channel.id}/verify`,
        headers: { cookie: admin.cookie! },
      });
      const handed = providerMock.verify.mock.calls[0]![0] as Record<string, string>;
      expect(handed.host).toBe("relay.new-provider.test");
      // The NEW secret went to the new host, and the old one did not.
      expect(decryptSecret(handed.password!)).toBe("a-different-secret");
    });

    it("S5c 200 — a field the credential is not scoped to still edits freely (#918)", async () => {
      // `port` is deliberately not scoped: the same credential on the same host
      // over 465 instead of 587 is the same credential going to the same place.
      // Without this, the guard would make every config edit demand the
      // password, which is the form of "secure" that gets switched off.
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!, { name: "retuned" });

      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: admin.cookie! },
        payload: {
          // The fixture's own host and user, unchanged — only the port moves.
          config: {
            host: "smtp.example.com",
            port: 465,
            user: "mailer",
            fromEmail: "no-reply@example.test",
          },
        },
      });
      expect(res.statusCode).toBe(200);

      // …and so does a write that touches no config at all.
      const renamed = await app.inject({
        method: "PATCH",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: admin.cookie! },
        payload: { name: "retuned-again" },
      });
      expect(renamed.statusCode).toBe(200);
    });

    it("🔴 S6 200 — clearing `isDefault` no longer opens the delete door (AC3, #919)", async () => {
      // The guard used to be on `isDefault`, and PATCH clears that flag with no
      // check at all: demote, then delete. A guard on a property one of the
      // guarded endpoints can change is not a guard, it is a speed bump.
      //
      // It is now on REACHABILITY, which no endpoint can flip in passing, so
      // this sequence is the test of the repair rather than of the flag.
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!, { name: "only", isDefault: true });
      await prisma.notificationEvent.create({
        data: {
          key: "account.welcome",
          label: "Welcome",
          isEnabled: true,
          channels: {
            create: {
              channelKind: "email",
              audience: "USER",
              isEnabled: true,
              position: 0,
              channelId: channel.id,
            },
          },
        },
      });

      const refused = await app.inject({
        method: "DELETE",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: admin.cookie! },
      });
      expect(refused.statusCode).toBe(409);

      // Demoting still works — `isDefault` is an ordering preference, not a
      // protection, and taking away its protective meaning is the repair.
      const demoted = await app.inject({
        method: "PATCH",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: admin.cookie! },
        payload: { isDefault: false },
      });
      expect(demoted.statusCode).toBe(200);
      await expectPersisted("notificationChannel", { id: channel.id }, { isDefault: false });

      // And the door stays shut, because the property the guard reads did not
      // change when the flag did.
      const still = await app.inject({
        method: "DELETE",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: admin.cookie! },
      });
      expect(still.statusCode).toBe(409);
      await expectPersisted("notificationChannel", { id: channel.id }, { isDefault: false });
    });

    it("🔴 S6b 409 — AC5: switching it off is the same silent drop through another door", async () => {
      // `candidateChannels` skips an inactive channel exactly as it skips a
      // deleted one. An operator who cannot delete it can switch it off, and
      // nothing would have said a word — so a guard on DELETE alone is a patch.
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!, { name: "only" });
      await prisma.notificationEvent.create({
        data: {
          key: "account.welcome",
          label: "Welcome",
          isEnabled: true,
          channels: {
            create: {
              channelKind: "email",
              audience: "USER",
              isEnabled: true,
              position: 0,
              channelId: channel.id,
            },
          },
        },
      });

      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: admin.cookie! },
        payload: { isActive: false },
      });
      expect(res.statusCode).toBe(409);
      await expectPersisted("notificationChannel", { id: channel.id }, { isActive: true });
      // AC4: the refusal names what would break, or it is a wall.
      expect(res.json().error.message).toContain("account.welcome");
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("DELETE /admin/notifications/channels/{id} — removing a config", () => {
    it("S1 204 — the round-trip: the row is gone", async () => {
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!);
      const res = await app.inject({
        method: "DELETE",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: admin.cookie! },
      });
      expect(res.statusCode).toBe(204);
      await expectGone("notificationChannel", { id: channel.id });
    });

    it("S2 404 — an id that is not a channel", async () => {
      const admin = await withAll();
      const res = await app.inject({
        method: "DELETE",
        url: `${BASE}/00000000-0000-4000-8000-000000000000`,
        headers: { cookie: admin.cookie! },
      });
      expectError(res, 404);
    });

    it("S3 403 — an admin without `notifications:manage` (the capability behind `destroy`)", async () => {
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!);
      const destroyer = await without("notifications.destroy");
      const res = await app.inject({
        method: "DELETE",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: destroyer.cookie! },
      });
      expect(res.statusCode).toBe(403);
      await expectPersisted("notificationChannel", { id: channel.id }, {});
    });

    it("🔴 S4 409 — the last channel an enabled event can reach is refused, by NAME (AC1, AC4)", async () => {
      // AC1. Deleting it used to succeed with no warning, and the send that
      // followed recorded a SKIPPED delivery three layers away in `notify` —
      // which is the only reason this was an operability defect rather than a
      // silent one. §6.10 chose refusal: a fallback needs a default that is
      // guaranteed to exist, and the guarantee is what this issue shows is
      // missing.
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!, { name: "the-only-one" });

      await prisma.notificationEvent.create({
        data: {
          key: "account.welcome",
          label: "Welcome",
          isEnabled: true,
          channels: {
            create: {
              channelKind: "email",
              audience: "USER",
              isEnabled: true,
              position: 0,
              channelId: channel.id,
            },
          },
        },
      });

      const res = await app.inject({
        method: "DELETE",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: admin.cookie! },
      });
      expect(res.statusCode).toBe(409);
      // AC4: WHICH events would lose their route. A refusal an operator cannot
      // act on is a wall, and "a channel is in use" is that wall.
      expect(res.json().error.message).toContain("account.welcome");
      await expectPersisted("notificationChannel", { id: channel.id }, { isActive: true });

      // And the reason the refusal exists: the send that follows does not skip
      // for a MISSING CHANNEL. (It skips for a missing template — this fixture
      // has none — which is a different fact and the one the assertion has to
      // be careful to distinguish, or it would pass for the wrong reason.)
      await notify("account.welcome", { name: "Ada" }, { user: "ada@example.com" });
      const deliveries = await prisma.notificationDelivery.findMany({
        where: { eventKey: "account.welcome" },
      });
      for (const delivery of deliveries) {
        expect(delivery.error ?? "").not.toContain("no email channel accepts");
      }
    });

    it("🔴 S4b 204 — AC2: a channel no enabled event needs is deleted, default or not", async () => {
      // The other side of the rule. A guard that refuses everything is not a
      // guard either, and `isDefault` must no longer be able to block this.
      const admin = await withAll();
      const spare = await makeChannel(admin.cookie!, { name: "spare", isDefault: true });

      const res = await app.inject({
        method: "DELETE",
        url: `${BASE}/${spare.id}`,
        headers: { cookie: admin.cookie! },
      });
      expect(res.statusCode).toBe(204);
      await expectGone("notificationChannel", { id: spare.id });
    });

    it("🔴 S4c 204 — a channel a DISABLED event routes to is deleted: it was never going to send", async () => {
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!, { name: "for-a-dormant-event" });
      await prisma.notificationEvent.create({
        data: {
          key: "account.welcome",
          label: "Welcome",
          isEnabled: false,
          channels: {
            create: {
              channelKind: "email",
              audience: "USER",
              isEnabled: true,
              position: 0,
              channelId: channel.id,
            },
          },
        },
      });

      const res = await app.inject({
        method: "DELETE",
        url: `${BASE}/${channel.id}`,
        headers: { cookie: admin.cookie! },
      });
      expect(res.statusCode).toBe(204);
    });

    it("🔴 S4d 204 — with a second channel of the kind, the first one goes", async () => {
      // The refusal is about the LAST one, not about being routed to. Two
      // events sharing one channel, and a spare of the same kind — the spare is
      // what the routes fall back to, so nothing is lost.
      const admin = await withAll();
      const bound = await makeChannel(admin.cookie!, { name: "bound" });
      await makeChannel(admin.cookie!, { name: "spare" });
      await prisma.notificationEvent.create({
        data: {
          key: "account.welcome",
          label: "Welcome",
          isEnabled: true,
          channels: {
            create: {
              channelKind: "email",
              audience: "USER",
              isEnabled: true,
              position: 0,
              channelId: bound.id,
            },
          },
        },
      });

      const res = await app.inject({
        method: "DELETE",
        url: `${BASE}/${bound.id}`,
        headers: { cookie: admin.cookie! },
      });
      expect(res.statusCode).toBe(204);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("POST /admin/notifications/channels/{id}/verify — the connection test", () => {
    it("S1 200 — 🔒 a failure discloses nothing: not the host, not the credential (#917)", async () => {
      // AC3, written from what an attacker would read rather than from what the
      // code returns. The double throws what nodemailer throws in SHAPE:
      // `Invalid login:` plus the server's own response, which names the
      // account, the host and the secret in one line.
      //
      // The defect was `err.message.slice(0, 200)` — the raw message,
      // truncated. **Truncation is not redaction**: the first 200 characters of
      // an SMTP rejection are exactly the part that names the account. The
      // endpoint that exists so a stored credential cannot be read back was
      // handing it out to anyone who could reach the channel.
      //
      // The assertions are negative on every fragment and read `res.body`, not
      // the parsed `error` field, so a future version that moves the provider's
      // words into some other property still fails here.
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!);
      providerMock.verify.mockRejectedValueOnce(
        new Error(`Invalid login: 535 5.7.8 authentication failed for mailer with ${SECRET}`),
      );

      const res = await app.inject({
        method: "POST",
        url: `${BASE}/${channel.id}/verify`,
        headers: { cookie: admin.cookie! },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).not.toContain(SECRET);
      expect(res.body).not.toContain("smtp.example.com");
      expect(res.body).not.toContain("535 5.7.8");
      expect(res.body).not.toContain("Invalid login");
      expect(res.body).not.toContain("mailer");

      // What the operator DOES get: the classification, a sentence, and the id.
      const body = res.json() as {
        ok: boolean;
        error: string;
        reason: string;
        correlationId: string;
      };
      expect(body.ok).toBe(false);
      expect(body.reason).toBe("auth");
      expect(body.correlationId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      // Resolved at the edge, so it is a sentence and not a bare key.
      expect(body.error).toContain("rejected our credentials");
    });

    it("S2 200 — 🔒 the log keeps what the body gives up, under the same id (AC2)", async () => {
      // The other half of the trade. Redaction that also loses the message
      // would move the problem to support rather than fix it, so the guard
      // measures BOTH sides of the same failure: the id in the response is the
      // id on the log line, and the log line still carries the provider's own
      // words.
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!);
      const warnings = vi.spyOn(logger, "warn").mockImplementation(() => logger);
      try {
        providerMock.verify.mockRejectedValueOnce(
          new Error(`Invalid login: 535 5.7.8 authentication failed for mailer with ${SECRET}`),
        );
        const res = await app.inject({
          method: "POST",
          url: `${BASE}/${channel.id}/verify`,
          headers: { cookie: admin.cookie! },
        });
        const { correlationId } = res.json() as { correlationId: string };

        const line = warnings.mock.calls.find(
          (call) => (call[0] as { correlationId?: string })?.correlationId === correlationId,
        );
        expect(line, "no log line carries the id the caller was given").toBeDefined();
        const context = line![0] as { err: Error; reason: string; channelId: string };
        expect(context.err.message).toContain(SECRET);
        expect(context.reason).toBe("auth");
        expect(context.channelId).toBe(channel.id);
      } finally {
        warnings.mockRestore();
      }
    });

    it("S3 200 — the reason tells the five apart, so an operator is sent to the right place", async () => {
      // A closed set is only worth having if its members are distinguishable.
      // Measured across one failure of each shape — including the Node network
      // errors that carry the useful part in `code` and nothing in the text,
      // which is why the classifier reads more than `message`.
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!);

      const cases: ReadonlyArray<readonly [unknown, string]> = [
        [new Error("535 5.7.8 authentication failed"), "auth"],
        [Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }), "connection"],
        [Object.assign(new Error("greeting never received"), { code: "ETIMEDOUT" }), "timeout"],
        [new Error("550 5.1.1 recipient rejected"), "refused"],
        [new Error("the sky turned green"), "unknown"],
      ];

      const seen: string[] = [];
      for (const [thrown, expected] of cases) {
        providerMock.verify.mockRejectedValueOnce(thrown);
        const res = await app.inject({
          method: "POST",
          url: `${BASE}/${channel.id}/verify`,
          headers: { cookie: admin.cookie! },
        });
        const body = res.json() as { reason: string };
        expect(body.reason, `${String(thrown)} should classify as ${expected}`).toBe(expected);
        seen.push(body.reason);
      }
      // All five, not four and a duplicate.
      expect(new Set(seen).size).toBe(5);
    });

    it("S4 200 — verify sends nothing", async () => {
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!);
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/${channel.id}/verify`,
        headers: { cookie: admin.cookie! },
      });
      // `blockedBy: null` is the positive half of #931: the provider was
      // actually called, as opposed to a switch refusing to try.
      expect(res.json()).toEqual({ ok: true, blockedBy: null });
      expect(providerMock.send).not.toHaveBeenCalled();
      await expectRowCount("notificationDelivery", {}, 0);
    });

    it("S5 404 — an id that is not a channel", async () => {
      const admin = await withAll();
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/00000000-0000-4000-8000-000000000000/verify`,
        headers: { cookie: admin.cookie! },
      });
      expectError(res, 404);
    });

    it("S6 403 — an admin without `notifications:manage` (the capability behind `create`)", async () => {
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!);
      const outsider = await without("notifications.create");
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/${channel.id}/verify`,
        headers: { cookie: outsider.cookie! },
      });
      expect(res.statusCode).toBe(403);
    });

    it("S7 — the six permission names on this surface are one grant, not six", async () => {
      // The scenario every 403 above would otherwise leave as an impression.
      // Each route names its own permission, so the file reads as though a role
      // could be given read access to the channel registry without the power to
      // delete a channel or to make the system open a connection. It cannot: one
      // `notifications:manage` row opens all seven routes, and there is no
      // narrower grant to hold, because a role stores coarse capabilities.
      //
      // Asserted as REACHABILITY and not as a 200 — `/verify` and `/test` answer
      // 200 with `{ok:false}` on a provider failure, and a scenario that keyed
      // on the status alone would keep passing if the gate moved.
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!, { name: "one-grant" });
      const calls: [string, string][] = [
        ["GET", BASE],
        ["GET", `${BASE}/${channel.id}`],
        ["PATCH", `${BASE}/${channel.id}`],
        ["POST", `${BASE}/${channel.id}/verify`],
        ["POST", `${BASE}/${channel.id}/test`],
        ["DELETE", `${BASE}/${channel.id}`],
      ];
      const statuses: number[] = [];
      for (const [method, url] of calls) {
        const res = await app.inject({
          method: method as "GET",
          url,
          headers: { cookie: admin.cookie! },
          ...(method === "PATCH" ? { payload: { isActive: true } } : {}),
        });
        statuses.push(res.statusCode);
      }
      expect(statuses.every((code) => code !== 403)).toBe(true);
      // And the same six are all 403 for an admin who holds a capability that is
      // simply a different one — the grant is the whole of the boundary.
      const outsider = await without("notifications.list");
      const denied: number[] = [];
      for (const [method, url] of calls) {
        const res = await app.inject({
          method: method as "GET",
          url,
          headers: { cookie: outsider.cookie! },
          ...(method === "PATCH" ? { payload: { isActive: true } } : {}),
        });
        denied.push(res.statusCode);
      }
      expect(denied).toEqual([403, 403, 403, 403, 403, 403]);
    });

    it("S8 401 — no cookie", async () => {
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!);
      const res = await app.inject({ method: "POST", url: `${BASE}/${channel.id}/verify` });
      expect(res.statusCode).toBe(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("POST /admin/notifications/channels/{id}/test — the test send", () => {
    it("S1 200 — the recipient comes from the session and a `to` in the body is ignored (AC2)", async () => {
      // The route declares no body schema, so Fastify accepts one and hands it
      // to a handler that never reads it. That is the right outcome and the
      // wrong reason to leave untested: the address is taken from
      // `request.adminUser.email`, and nothing in the request can move it.
      const admin = await asAdminWithCapability(app, MANAGE as never, {
        email: "ops-tester@example.test",
      });
      const channel = await makeChannel(admin.cookie!);

      const res = await app.inject({
        method: "POST",
        url: `${BASE}/${channel.id}/test`,
        headers: { cookie: admin.cookie! },
        payload: { to: "attacker@evil.test", subject: "pwn", body: "<p>arbitrary</p>" },
      });
      // `blockedBy: null` is the positive half of #931: the provider was
      // actually called, as opposed to a switch refusing to try.
      expect(res.json()).toEqual({ ok: true, blockedBy: null });
      expect(providerMock.send).toHaveBeenCalledOnce();
      const [, message] = providerMock.send.mock.calls[0]!;
      expect(message).toMatchObject({ to: "ops-tester@example.test" });
      expect(JSON.stringify(message)).not.toContain("attacker@evil.test");
      expect(JSON.stringify(message)).not.toContain("arbitrary");
    });

    it("S2 200 — the test send persists no delivery record (AC2)", async () => {
      // It calls the provider directly rather than going through `notify`, so
      // nothing lands in the delivery ledger. That keeps an operator's dry run
      // out of the analytics an operator later reads.
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!);
      await app.inject({
        method: "POST",
        url: `${BASE}/${channel.id}/test`,
        headers: { cookie: admin.cookie! },
      });
      await expectRowCount("notificationDelivery", {}, 0);
      expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    });

    it("S3 200 — a provider failure is reported, not thrown", async () => {
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!);
      providerMock.send.mockRejectedValueOnce(new Error("relay refused"));
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/${channel.id}/test`,
        headers: { cookie: admin.cookie! },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ ok: false });
    });

    it("S4 404 — an id that is not a channel", async () => {
      const admin = await withAll();
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/00000000-0000-4000-8000-000000000000/test`,
        headers: { cookie: admin.cookie! },
      });
      expectError(res, 404);
    });

    it("S5 403 — an admin without `notifications:manage` (the capability behind `process`)", async () => {
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!);
      const tester = await without("notifications.process");
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/${channel.id}/test`,
        headers: { cookie: tester.cookie! },
      });
      expect(res.statusCode).toBe(403);
      expect(providerMock.send).not.toHaveBeenCalled();
    });

    it("S6 401 — no cookie", async () => {
      const admin = await withAll();
      const channel = await makeChannel(admin.cookie!);
      const res = await app.inject({ method: "POST", url: `${BASE}/${channel.id}/test` });
      expect(res.statusCode).toBe(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("the stand-in provider and the one it stands in for", () => {
    it("🔴 declare the same fields, with the same secret and scope flags (#918)", async () => {
      // The registry is mocked at the top of this file so `send` and `verify`
      // can be counted, and the mock re-declares `configFields`. That copy is
      // the seam a fake can outlive: #918's guard reads `scopesSecret` from the
      // provider, and every scenario above reads it from the copy — so adding
      // the declaration to SMTP and forgetting the copy would leave the guard
      // untested while looking tested, which is worse than untested.
      //
      // The real module is imported here, past the mock, with `importActual`.
      const actual = await vi.importActual<
        typeof import("../../../src/services/notifications/providers/smtp.provider.js")
      >("../../../src/services/notifications/providers/smtp.provider.js");
      const registry = await import("../../../src/services/notifications/providers/registry.js");
      const stub = registry.findProvider("EMAIL_SMTP")!;

      const shape = (
        fields: readonly { name: string; secret?: boolean; scopesSecret?: boolean }[],
      ) =>
        fields
          .map((f) => `${f.name}:${f.secret ? "secret" : "-"}:${f.scopesSecret ? "scoped" : "-"}`)
          .sort();

      expect(shape(stub.configFields), "the stand-in has drifted from the provider").toEqual(
        shape(actual.smtpProvider.configFields),
      );
    });
  });
});
