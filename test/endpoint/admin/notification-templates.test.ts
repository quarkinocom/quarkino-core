import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdminWithCapability } from "../../helpers/actors.js";
import { expectError } from "../../helpers/contract.js";
import { expectGone, expectPersisted, expectRowCount } from "../../helpers/round-trip.js";

/**
 * T30.60 — admin notification templates (#629).
 *
 * ## Already covered elsewhere — referenced, not repeated
 *
 * `test/integration/admin-notification-templates.test.ts` (M11 T11.3) is a
 * thorough file and most of this bundle's template acceptance criteria are
 * already met by it: an undeclared variable is refused on save and on preview,
 * a disallowed tag is sanitised, reset restores the default, preview renders
 * from sample context without executing markup, an unresolved placeholder is
 * NAMED rather than rendered, preview works for an event never saved, the
 * preview sends nothing and bills nothing, and the test send refuses a
 * caller-supplied destination, refuses an unverified operator address, records
 * a test that did not go out, and is gated at the route.
 *
 * This file takes the parts it does not reach: the ambient-variable property
 * that makes a shipped default re-savable, the translation-locale branch of
 * reset, the pattern-argument guards, and the 404/400 split on the template
 * surface's own key and kind validation — which is a SECOND write point,
 * deliberately separate from the routing one.
 */

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { syncNotificationEvents } =
  await import("../../../src/services/notifications/events/sync.js");

const KEY = "account.welcome";
const BASE = `/admin/notifications/events/${KEY}/templates/email`;
const MANAGE = ["notifications:manage"] as const;
const OTHER = ["media:manage"] as const;

describe("admin notification templates (T30.60)", () => {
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
    vi.clearAllMocks();
    await syncNotificationEvents(prisma);
  });

  const admin = () => asAdminWithCapability(app, MANAGE as never, { emailVerifiedAt: new Date() });
  const outsider = () => asAdminWithCapability(app, OTHER as never);

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET /admin/notifications/events/{key}/templates/{channelKind} — the editor's copy", () => {
    it("S1 200 — the variable list the editor is given includes the AMBIENT one", async () => {
      // The property this whole document turns on. `account.welcome` declares
      // `variables: ["firstName"]` in code, and the template it ships with says
      // "Welcome to {{siteName}}". Those two facts are only compatible because
      // `AMBIENT_TEMPLATE_VARIABLES` is appended to what the editor is told.
      // Without it the editor would show a list that forbids the very body it
      // is displaying, and the first operator to change one word would be told
      // their template references an undeclared variable.
      const actor = await admin();
      const res = await app.inject({
        method: "GET",
        url: `${BASE}?audience=USER`,
        headers: { cookie: actor.cookie! },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { variables: string[]; subject: string; isCustomized: boolean };
      expect(body.variables).toEqual(expect.arrayContaining(["firstName", "siteName"]));
      expect(body.subject).toContain("{{siteName}}");
      expect(body.isCustomized).toBe(false);
    });

    it("S2 404 — an event key nobody declares", async () => {
      const actor = await admin();
      const res = await app.inject({
        method: "GET",
        url: `/admin/notifications/events/nobody.declares_this/templates/email?audience=USER`,
        headers: { cookie: actor.cookie! },
      });
      expectError(res, 404);
    });

    it("S3 400 — a registered kind this event does not route to", async () => {
      // The template surface validates the key and the kind itself rather than
      // trusting the routing surface to have done it. The service comment says
      // why: "asserting it once and hoping is how the second write path
      // acquires a gap."
      const actor = await admin();
      const res = await app.inject({
        method: "GET",
        url: `/admin/notifications/events/${KEY}/templates/inbox?audience=USER`,
        headers: { cookie: actor.cookie! },
      });
      expect(res.statusCode).toBe(400);
    });

    it("S4 400 — the audience is required and constrained", async () => {
      const actor = await admin();
      const missing = await app.inject({
        method: "GET",
        url: BASE,
        headers: { cookie: actor.cookie! },
      });
      expect(missing.statusCode).toBe(400);
      const bogus = await app.inject({
        method: "GET",
        url: `${BASE}?audience=EVERYONE`,
        headers: { cookie: actor.cookie! },
      });
      expect(bogus.statusCode).toBe(400);
    });

    it("S5 403 — an admin without `notifications:manage`", async () => {
      const other = await outsider();
      const res = await app.inject({
        method: "GET",
        url: `${BASE}?audience=USER`,
        headers: { cookie: other.cookie! },
      });
      expect(res.statusCode).toBe(403);
    });

    it("S6 401 — no cookie", async () => {
      const res = await app.inject({ method: "GET", url: `${BASE}?audience=USER` });
      expect(res.statusCode).toBe(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("PUT /admin/notifications/events/{key}/templates/{channelKind} — saving an edit", () => {
    it("S1 200 — the shipped default can be saved back verbatim", async () => {
      // The end-to-end form of the ambient-variable property, and the scenario
      // that would have caught it as a defect. GET the template the instance
      // ships with, PUT exactly what came back, and it must be accepted — an
      // operator who opens the editor and presses Save without typing anything
      // is the most ordinary thing this endpoint will ever be asked to do.
      const actor = await admin();
      const got = await app.inject({
        method: "GET",
        url: `${BASE}?audience=USER`,
        headers: { cookie: actor.cookie! },
      });
      const shipped = got.json() as { subject: string; body: string };
      expect(shipped.subject).toContain("{{siteName}}");

      const res = await app.inject({
        method: "PUT",
        url: BASE,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER", subject: shipped.subject, body: shipped.body },
      });
      expect(res.statusCode).toBe(200);
      await expectPersisted(
        "notificationTemplate",
        { eventKey: KEY, channelKind: "email", audience: "USER", locale: "en" },
        { subject: shipped.subject, isCustomized: true },
      );
    });

    it("S2 200 — the round-trip: an edit is stored and marked customised", async () => {
      const actor = await admin();
      const res = await app.inject({
        method: "PUT",
        url: BASE,
        headers: { cookie: actor.cookie! },
        payload: {
          audience: "USER",
          subject: "Hello {{firstName}}",
          body: "<p>Hello {{firstName}}, welcome to {{siteName}}.</p>",
        },
      });
      expect(res.statusCode).toBe(200);
      await expectPersisted(
        "notificationTemplate",
        { eventKey: KEY, channelKind: "email", audience: "USER", locale: "en" },
        { subject: "Hello {{firstName}}", isCustomized: true },
      );
    });

    it("S3 400 — a variable the event does not declare, and nothing is stored", async () => {
      // M11 proves the 400. What it does not assert is that the refusal is
      // atomic — a partial write here would leave the subject saved and the
      // body rejected, which is the state an operator cannot see or undo.
      const actor = await admin();
      const before = await prisma.notificationTemplate.findFirst({
        where: { eventKey: KEY, channelKind: "email", audience: "USER", locale: "en" },
      });
      const res = await app.inject({
        method: "PUT",
        url: BASE,
        headers: { cookie: actor.cookie! },
        payload: {
          audience: "USER",
          subject: "Hello {{firstName}}",
          body: "<p>Your card ending {{cardLastFour}}.</p>",
        },
      });
      expect(res.statusCode).toBe(400);
      await expectPersisted(
        "notificationTemplate",
        { id: before!.id },
        { subject: before!.subject, body: before!.body, isCustomized: false },
      );
    });

    it("🔴 S4 422 — the three layers agree now, and the answer names the field (#934, AC4)", async () => {
      // AC4 asks for the three layers to be asserted TOGETHER, because a repair
      // in one with the other two untested is how this shape returns:
      //
      //   the SCHEMA declares `patternRef`/`patternArgs` under
      //   `additionalProperties: false`, so they are valid input by design;
      //   the CONTROLLER used to destructure `{ audience, subject, body }` and
      //   drop them;
      //   the SERVICE validates them three ways and writes them.
      //
      // The proof is still the STATUS rather than the stored row. `email` does
      // not support patterns, so the service's own guard must now refuse — and
      // a 200 could only mean the service never saw the fields.
      const actor = await admin();
      const res = await app.inject({
        method: "PUT",
        url: BASE,
        headers: { cookie: actor.cookie! },
        payload: {
          audience: "USER",
          subject: "Hi {{firstName}}",
          body: "<p>Hi {{firstName}}.</p>",
          patternRef: "welcome_v1",
          patternArgs: ["cardLastFour"],
        },
      });
      // AC5: a request-BODY field the caller can correct is a 422 naming the
      // field, not a 400 — §1 of the contract standards, the same
      // reconciliation W7.14 applied elsewhere. A form needs to know which
      // input to put the message under.
      expectError(res, 422, "VALIDATION_FAILED");
      expect(Object.keys(res.json().error.details.fields)).toContain("patternRef");
      await expectPersisted(
        "notificationTemplate",
        { eventKey: KEY, channelKind: "email", audience: "USER", locale: "en" },
        { patternRef: null, patternArgs: [] },
      );
    });

    it("🔴 S5 200 — an edit that does not mention the pattern leaves it alone (#934, AC1)", async () => {
      // The half that was dangerous. `saveTemplateForAdmin` wrote
      // `patternRef: input.patternRef ?? null` on every save and the controller
      // guaranteed `input.patternRef` was always undefined — so any stored
      // reference was erased by the next edit, including one that only changed
      // the subject. `patchedValue` now distinguishes omitted from null.
      //
      // The row is written directly because no event declares an SMS channel
      // yet, so no template with a pattern can be reached through this route —
      // and the erasure should not wait for the first SMS event to be found.
      const actor = await admin();
      const row = await prisma.notificationTemplate.findFirst({
        where: { eventKey: KEY, channelKind: "email", audience: "USER", locale: "en" },
      });
      await prisma.notificationTemplate.update({
        where: { id: row!.id },
        data: { patternRef: "approved_pattern_7", patternArgs: ["firstName"] },
      });

      const res = await app.inject({
        method: "PUT",
        url: BASE,
        headers: { cookie: actor.cookie! },
        payload: {
          audience: "USER",
          subject: "Only the subject changed {{firstName}}",
          body: row!.body,
        },
      });
      expect(res.statusCode).toBe(200);
      await expectPersisted(
        "notificationTemplate",
        { id: row!.id },
        {
          subject: "Only the subject changed {{firstName}}",
          patternRef: "approved_pattern_7",
          patternArgs: ["firstName"],
        },
      );
      // And the READ returns it — the third layer, which a repair to the write
      // alone would leave unproven.
      const read = await app.inject({
        method: "GET",
        url: `${BASE}?audience=USER`,
        headers: { cookie: actor.cookie! },
      });
      expect(read.json().patternRef).toBe("approved_pattern_7");
    });

    it("🔴 S5b 200 — an explicit null CLEARS it, which is a different request from omitting it (AC3)", async () => {
      const actor = await admin();
      const row = await prisma.notificationTemplate.findFirst({
        where: { eventKey: KEY, channelKind: "email", audience: "USER", locale: "en" },
      });
      await prisma.notificationTemplate.update({
        where: { id: row!.id },
        data: { patternRef: "approved_pattern_7", patternArgs: ["firstName"] },
      });

      const res = await app.inject({
        method: "PUT",
        url: BASE,
        headers: { cookie: actor.cookie! },
        payload: {
          audience: "USER",
          subject: row!.subject,
          body: row!.body,
          patternRef: null,
          patternArgs: [],
        },
      });
      expect(res.statusCode).toBe(200);
      await expectPersisted(
        "notificationTemplate",
        { id: row!.id },
        { patternRef: null, patternArgs: [] },
      );
    });

    it("S6 404 — an event key nobody declares, and no template row is created", async () => {
      const actor = await admin();
      const before = await prisma.notificationTemplate.count();
      const res = await app.inject({
        method: "PUT",
        url: `/admin/notifications/events/nobody.declares_this/templates/email`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER", subject: "x", body: "<p>y</p>" },
      });
      expectError(res, 404);
      await expectRowCount("notificationTemplate", {}, before);
    });

    it("S7 403 — an admin without `notifications:manage`, and the template is untouched", async () => {
      const other = await outsider();
      const res = await app.inject({
        method: "PUT",
        url: BASE,
        headers: { cookie: other.cookie! },
        payload: { audience: "USER", subject: "Hi {{firstName}}", body: "<p>Hi.</p>" },
      });
      expect(res.statusCode).toBe(403);
      await expectPersisted(
        "notificationTemplate",
        { eventKey: KEY, channelKind: "email", audience: "USER", locale: "en" },
        { isCustomized: false },
      );
    });

    it("S8 401 — no cookie", async () => {
      const res = await app.inject({
        method: "PUT",
        url: BASE,
        payload: { audience: "USER", subject: "x", body: "<p>y</p>" },
      });
      expect(res.statusCode).toBe(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("POST /admin/notifications/events/{key}/templates/{channelKind}/preview — the safe render", () => {
    it("S1 200 — the context is bracketed placeholders, so no real data can appear (AC5)", async () => {
      // The context is built as `{[v]: "[v]"}` from the declared variables and
      // nothing else is read — not a customer row, not the channel config, not
      // an id. So the acceptance criterion holds by construction, and this
      // asserts the construction rather than sampling the output for things it
      // happens not to contain.
      const actor = await admin();
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/preview`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER" },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { subject: string; unresolved: string[] };
      expect(body.subject).toContain("[siteName]");
      // The shipped default resolves cleanly — every placeholder in it is
      // declared. An `unresolved` entry here would be the instance telling the
      // operator its own default template is broken.
      expect(body.unresolved).toEqual([]);
    });

    it("S2 200 — a preview writes nothing and queues nothing", async () => {
      const actor = await admin();
      await app.inject({
        method: "POST",
        url: `${BASE}/preview`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER" },
      });
      await expectRowCount("notificationDelivery", {}, 0);
      expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    });

    it("S3 200 — a candidate body is previewed without being saved", async () => {
      // The editor's live preview. The distinguishing assertion is the stored
      // row, not the rendered output: a preview that quietly persisted would
      // look identical in the response and would publish an operator's
      // half-finished draft.
      const actor = await admin();
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/preview`,
        headers: { cookie: actor.cookie! },
        payload: {
          audience: "USER",
          subject: "Draft for {{firstName}}",
          body: "<p>Draft body for {{firstName}}.</p>",
        },
      });
      expect(res.statusCode).toBe(200);
      expect((res.json() as { subject: string }).subject).toContain("[firstName]");
      await expectPersisted(
        "notificationTemplate",
        { eventKey: KEY, channelKind: "email", audience: "USER", locale: "en" },
        { isCustomized: false },
      );
    });

    it("S4 404 — an event key nobody declares", async () => {
      const actor = await admin();
      const res = await app.inject({
        method: "POST",
        url: `/admin/notifications/events/nobody.declares_this/templates/email/preview`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER" },
      });
      expectError(res, 404);
    });

    it("S5 403 — an admin without `notifications:manage`", async () => {
      const other = await outsider();
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/preview`,
        headers: { cookie: other.cookie! },
        payload: { audience: "USER" },
      });
      expect(res.statusCode).toBe(403);
    });

    it("S6 401 — no cookie", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/preview`,
        payload: { audience: "USER" },
      });
      expect(res.statusCode).toBe(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("POST /admin/notifications/events/{key}/templates/{channelKind}/reset — back to the shipped copy", () => {
    it("S1 200 — an edit is undone and the customised flag comes off (AC2)", async () => {
      const actor = await admin();
      const before = await prisma.notificationTemplate.findFirst({
        where: { eventKey: KEY, channelKind: "email", audience: "USER", locale: "en" },
      });
      await app.inject({
        method: "PUT",
        url: BASE,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER", subject: "Mine {{firstName}}", body: "<p>Mine.</p>" },
      });

      const res = await app.inject({
        method: "POST",
        url: `${BASE}/reset`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER" },
      });
      expect(res.statusCode).toBe(200);
      await expectPersisted(
        "notificationTemplate",
        { id: before!.id },
        { subject: before!.subject, body: before!.body, isCustomized: false },
      );
    });

    it("S2 200 — resetting a template nobody customised is a no-op, not an error (AC2)", async () => {
      // The acceptance criterion asks for this explicitly. It holds because
      // `syncNotificationEvents` seeds a row for every declared event, so the
      // fallback-locale branch always finds one to rewrite. Worth pinning: if
      // seeding ever became lazy, this endpoint would start 404ing on exactly
      // the templates an operator has never touched.
      const actor = await admin();
      const before = await prisma.notificationTemplate.findFirst({
        where: { eventKey: KEY, channelKind: "email", audience: "USER", locale: "en" },
      });
      expect(before!.isCustomized).toBe(false);

      const res = await app.inject({
        method: "POST",
        url: `${BASE}/reset`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER" },
      });
      expect(res.statusCode).toBe(200);
      await expectPersisted(
        "notificationTemplate",
        { id: before!.id },
        { subject: before!.subject, body: before!.body, isCustomized: false },
      );
    });

    it("S3 200 — resetting a TRANSLATION deletes the row so the locale falls back", async () => {
      // The other half of reset, and a different operation on the same route.
      // The fallback-locale row is the code-managed base and is rewritten; a
      // translation is an override and is REMOVED, so the locale falls back to
      // the base rather than being pinned to a stale copy of it. The branch the
      // M11 file does not reach.
      const actor = await admin();
      const saved = await app.inject({
        method: "PUT",
        url: `${BASE}?locale=fa`,
        headers: { cookie: actor.cookie! },
        payload: {
          audience: "USER",
          locale: "fa",
          subject: "سلام {{firstName}}",
          body: "<p>خوش آمدید {{firstName}}.</p>",
        },
      });
      expect(saved.statusCode).toBe(200);
      const translation = await prisma.notificationTemplate.findFirst({
        where: { eventKey: KEY, channelKind: "email", audience: "USER", locale: "fa" },
      });
      expect(translation).not.toBeNull();

      const res = await app.inject({
        method: "POST",
        url: `${BASE}/reset`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER", locale: "fa" },
      });
      expect(res.statusCode).toBe(200);
      await expectGone("notificationTemplate", { id: translation!.id });
      // And the base row is untouched — a reset of one locale must not rewrite
      // another's copy.
      await expectPersisted(
        "notificationTemplate",
        { eventKey: KEY, channelKind: "email", audience: "USER", locale: "en" },
        { isCustomized: false },
      );
      expect((res.json() as { fallsBack: boolean }).fallsBack).toBe(true);
    });

    it("S4 404 — an event key nobody declares", async () => {
      const actor = await admin();
      const res = await app.inject({
        method: "POST",
        url: `/admin/notifications/events/nobody.declares_this/templates/email/reset`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER" },
      });
      expectError(res, 404);
    });

    it("S5 403 — an admin without `notifications:manage`, and the edit survives", async () => {
      const actor = await admin();
      await app.inject({
        method: "PUT",
        url: BASE,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER", subject: "Mine {{firstName}}", body: "<p>Mine.</p>" },
      });
      const other = await outsider();
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/reset`,
        headers: { cookie: other.cookie! },
        payload: { audience: "USER" },
      });
      expect(res.statusCode).toBe(403);
      await expectPersisted(
        "notificationTemplate",
        { eventKey: KEY, channelKind: "email", audience: "USER", locale: "en" },
        { subject: "Mine {{firstName}}", isCustomized: true },
      );
    });

    it("S6 401 — no cookie", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/reset`,
        payload: { audience: "USER" },
      });
      expect(res.statusCode).toBe(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("POST /admin/notifications/events/{key}/templates/{channelKind}/test-send — one real message", () => {
    it("S1 404 — an event key nobody declares", async () => {
      // The security properties of this endpoint — it refuses a caller-supplied
      // destination, refuses an unverified operator address, records a send
      // that did not go out and is gated at the route — are all proved in
      // `test/integration/admin-notification-templates.test.ts` under `#343`.
      // What that file does not assert is the unknown-key case, which is this
      // bundle's AC 4 applied to the template surface.
      const actor = await admin();
      const res = await app.inject({
        method: "POST",
        url: `/admin/notifications/events/nobody.declares_this/templates/email/test-send`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER" },
      });
      expectError(res, 404);
    });

    it("S2 400 — a registered kind this event does not route to", async () => {
      const actor = await admin();
      const res = await app.inject({
        method: "POST",
        url: `/admin/notifications/events/${KEY}/templates/inbox/test-send`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER" },
      });
      expect(res.statusCode).toBe(400);
    });

    it("S3 403 — an admin without `notifications:manage`, and nothing is queued", async () => {
      const other = await outsider();
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/test-send`,
        headers: { cookie: other.cookie! },
        payload: { audience: "USER" },
      });
      expect(res.statusCode).toBe(403);
      expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    });

    it("S4 401 — no cookie, and nothing is queued", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/test-send`,
        payload: { audience: "USER" },
      });
      expect(res.statusCode).toBe(401);
      expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    });
  });
});
