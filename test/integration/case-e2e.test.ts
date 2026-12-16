import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

// In-memory S3 so document upload/download never hits a real bucket.
vi.mock("@aws-sdk/client-s3", () => {
  const store = new Map<string, { body: Buffer; contentType?: string }>();
  class S3Client {
    async send(command: { __type: string; input: Record<string, unknown> }) {
      const key = command.input.Key as string;
      if (command.__type === "put") {
        store.set(key, {
          body: command.input.Body as Buffer,
          contentType: command.input.ContentType as string,
        });
        return {};
      }
      if (command.__type === "get") {
        const object = store.get(key);
        if (!object) {
          const error = new Error("NoSuchKey");
          error.name = "NoSuchKey";
          throw error;
        }
        const { Readable } = await import("node:stream");
        return { Body: Readable.from(object.body), ContentType: object.contentType };
      }
      return {};
    }
  }
  class PutObjectCommand {
    __type = "put";
    constructor(public input: Record<string, unknown>) {}
  }
  class GetObjectCommand {
    __type = "get";
    constructor(public input: Record<string, unknown>) {}
  }
  class DeleteObjectCommand {
    __type = "delete";
    constructor(public input: Record<string, unknown>) {}
  }
  return { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand };
});

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { CASE_FIXTURE, caseFixture } = await import("../fixtures/cases.js");

const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("receipt")]);

function multipart(filename: string, contentType: string, buffer: Buffer) {
  const boundary = "----boundary" + Math.random().toString(16).slice(2);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    payload: Buffer.concat([head, buffer, tail]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

describe("case engine end-to-end (M22 T22.7)", () => {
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

  async function admin(adminRole: "SUPPORT") {
    const u = await prisma.user.create({
      data: {
        email: `officer-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
      },
    });
    await giveSystemRole(u.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
    return { id: u.id, cookie: `access_token=${app.jwt.sign({ userId: u.id })}` };
  }
  async function customer() {
    const u = await prisma.user.create({
      data: {
        email: `c-${Math.random().toString(36).slice(2)}@x.com`,
        role: "CUSTOMER",
        firstName: "Ada",
      },
    });
    return { id: u.id, email: u.email, cookie: `access_token=${app.jwt.sign({ userId: u.id })}` };
  }

  it("🔒 refuses a case whose form was unpublished mid-flight (#926)", async () => {
    /*
     * The task's risk note, and the half that matters more than the read: a
     * case type may only be configured with a PUBLISHED form, but nothing stops
     * the form being unpublished the day after. Before #926 the case surface
     * answered with a stale field list, and the write path was worse — the
     * validator got an empty field set, validated the submitted data against
     * nothing, and persisted `data: {}`. A case created, filled and submitted
     * with no dynamic data at all, silently, and nobody finds out.
     *
     * 🔴 Both halves asserted: the refusal, AND that no row was written. A
     * status assertion alone cannot tell a refusal from a refusal that wrote
     * first.
     */
    await caseFixture();
    const c = await customer();

    const before = await prisma.case.count();
    await prisma.form.updateMany({ data: { status: "DRAFT" } });

    const created = await app.inject({
      method: "POST",
      url: "/me/cases",
      headers: { cookie: c.cookie },
      payload: {
        type: "case_service",
        slug: CASE_FIXTURE.service,
        data: { ...CASE_FIXTURE.answers },
      },
    });
    expect(created.statusCode).toBe(409);
    expect(created.json().error?.messageKey ?? created.json().error?.code).toBeTruthy();
    expect(await prisma.case.count(), "refused, and nothing was written").toBe(before);

    // The control: republish and the same request succeeds, so the refusal is
    // about the form's state and not about the fixture.
    await prisma.form.updateMany({ data: { status: "PUBLISHED" } });
    const retried = await app.inject({
      method: "POST",
      url: "/me/cases",
      headers: { cookie: c.cookie },
      payload: {
        type: "case_service",
        slug: CASE_FIXTURE.service,
        data: { ...CASE_FIXTURE.answers },
      },
    });
    expect(retried.statusCode, "the control: the same request works when published").toBe(201);
  });

  it("drives the full user → officer round-trip on a generic case type", async () => {
    // The fixture's repair service (proves the generic engine end-to-end).
    await caseFixture();
    const c = await customer();
    const officer = await admin("SUPPORT");

    // 1) The public case-form exposes the dynamic fields + required-doc checklist.
    const form = await app.inject({
      method: "GET",
      url: `/content/${CASE_FIXTURE.type}/${CASE_FIXTURE.service}/case-form`,
    });
    expect(form.statusCode).toBe(200);
    expect(form.json().fields.length).toBeGreaterThan(0);
    expect(form.json().requiredDocTypes.map((d: { key: string }) => d.key)).toContain(
      "proof_of_purchase",
    );

    // 2) Open a case with valid dynamic data.
    const created = await app.inject({
      method: "POST",
      url: "/me/cases",
      headers: { cookie: c.cookie },
      payload: {
        type: "case_service",
        slug: CASE_FIXTURE.service,
        data: { ...CASE_FIXTURE.answers },
      },
    });
    expect(created.statusCode).toBe(201);
    const caseId = created.json().id as string;

    // 3) Upload a proof-of-purchase document (RAW, magic-byte checked, privately owned).
    const file = multipart("receipt.pdf", "application/pdf", PDF);
    const up = await app.inject({
      method: "POST",
      url: `/me/cases/${caseId}/documents?type=proof_of_purchase`,
      headers: { cookie: c.cookie, ...file.headers },
      payload: file.payload,
    });
    expect(up.statusCode).toBe(201);
    const docId = up.json().id as string;

    // 4) Submit → advances to the next configured status + mints a tracking code.
    const submitted = await app.inject({
      method: "POST",
      url: `/me/cases/${caseId}/submit`,
      headers: { cookie: c.cookie },
    });
    expect(submitted.statusCode).toBe(200);
    expect(submitted.json().status).toBe("submitted");
    expect(submitted.json().trackingCode).toMatch(/^CASE-/);

    // 5) Officer sees it in the CRM and assigns it to themselves.
    const list = await app.inject({
      method: "GET",
      url: "/admin/cases",
      headers: { cookie: officer.cookie },
    });
    expect(list.json().items.some((x: { id: string }) => x.id === caseId)).toBe(true);
    const assign = await app.inject({
      method: "POST",
      url: `/admin/cases/${caseId}/assign`,
      headers: { cookie: officer.cookie },
      payload: { assigneeId: officer.id },
    });
    expect(assign.statusCode).toBe(200);

    // 6) Officer approves the document → owner notified + timeline event.
    const review = await app.inject({
      method: "PATCH",
      url: `/admin/cases/${caseId}/documents/${docId}/review`,
      headers: { cookie: officer.cookie },
      payload: { status: "approved", note: "clear scan" },
    });
    expect(review.statusCode).toBe(200);
    expect(review.json().status).toBe("approved");

    // 7) Officer advances the status per config (submitted → under_review).
    const advance = await app.inject({
      method: "PATCH",
      url: `/admin/cases/${caseId}/status`,
      headers: { cookie: officer.cookie },
      payload: { status: "under_review", note: "reviewing" },
    });
    expect(advance.statusCode).toBe(200);
    expect(advance.json().status).toBe("under_review");

    // 8) The customer sees the full timeline + document approved + the feed notifications.
    const detail = await app.inject({
      method: "GET",
      url: `/me/cases/${caseId}`,
      headers: { cookie: c.cookie },
    });
    const events = detail.json().timeline.map((e: { type: string }) => e.type);
    expect(events).toEqual(expect.arrayContaining(["document_reviewed", "status_changed"]));
    expect(detail.json().documents.byStatus.approved).toBe(1);

    // The inbox rows are written by the notification engine now (M41 T41.3b),
    // and `notify` is mocked in this file — so what the case engine owes here
    // is the EVENTS, each carrying the id the inbox row's `data` is built from.
    // Asserting rows while mocking the thing that writes them would assert the
    // coupling this milestone removed.
    for (const key of ["case.submitted", "case.document_reviewed", "case.status_changed"]) {
      expect(mockNotify.notify).toHaveBeenCalledWith(key, expect.anything(), expect.anything());
    }

    // 9) Guest tracking works for this (guestTracking:true) type.
    const track = await app.inject({
      method: "POST",
      url: "/cases/track",
      payload: { trackingCode: submitted.json().trackingCode, email: c.email },
    });
    expect(track.statusCode).toBe(200);
    expect(track.json().status).toBe("under_review");
  });

  describe("a case moved backwards can be answered (#888)", () => {
    /** Drive a case to `needs_info`, the status an operator uses to ask a question. */
    async function caseAwaitingCustomer() {
      await caseFixture();
      const c = await customer();
      const officer = await admin("SUPPORT");

      const created = await app.inject({
        method: "POST",
        url: "/me/cases",
        headers: { cookie: c.cookie },
        payload: {
          type: "case_service",
          slug: CASE_FIXTURE.service,
          data: { ...CASE_FIXTURE.answers },
        },
      });
      expect(created.statusCode).toBe(201);
      const caseId = created.json().id as string;

      expect(
        (
          await app.inject({
            method: "POST",
            url: `/me/cases/${caseId}/submit`,
            headers: { cookie: c.cookie },
          })
        ).statusCode,
      ).toBe(200);
      const firstSubmittedAt = (await prisma.case.findUniqueOrThrow({ where: { id: caseId } }))
        .submittedAt;
      expect(firstSubmittedAt).not.toBeNull();

      for (const status of ["under_review", "needs_info"]) {
        const moved = await app.inject({
          method: "PATCH",
          url: `/admin/cases/${caseId}/status`,
          headers: { cookie: officer.cookie },
          payload: {
            status,
            note: status === "needs_info" ? "Please send a photo of the item" : undefined,
          },
        });
        expect(moved.statusCode, `moving to ${status}`).toBe(200);
      }
      return { c, officer, caseId, firstSubmittedAt };
    }

    it("AC1/AC2 — the customer can answer, and the first submission date survives", async () => {
      const { c, caseId, firstSubmittedAt } = await caseAwaitingCustomer();

      /*
       * 🔴 The defect: editability was derived from `submittedAt` being set, so a
       * case an operator moved backwards to ask a question stayed locked and the
       * applicant could not answer it. Clearing the stamp instead would have lost
       * when the case was first submitted — so editability became its own
       * property, derived from the configured status.
       */
      const edited = await app.inject({
        method: "PATCH",
        url: `/me/cases/${caseId}`,
        headers: { cookie: c.cookie },
        payload: { data: { case_full_name: "Ada Lovelace", case_item_reference: "SB-002" } },
      });
      expect(edited.statusCode, "the applicant can answer the question").toBe(200);

      const resubmitted = await app.inject({
        method: "POST",
        url: `/me/cases/${caseId}/submit`,
        headers: { cookie: c.cookie },
      });
      expect(resubmitted.statusCode).toBe(200);

      const row = await prisma.case.findUniqueOrThrow({ where: { id: caseId } });
      // Forward from where it WAS, not from the initial status: `needs_info`
      // transitions to `under_review`, and `draft → submitted` would have sent it
      // behind the review it had already had.
      expect(row.status).toBe("under_review");
      expect(row.submittedAt, "the first submission date is untouched").toEqual(firstSubmittedAt);

      // AC2 — the timeline records both moves, told apart by type.
      const events = await prisma.caseEvent.findMany({
        where: { caseId },
        orderBy: { createdAt: "asc" },
      });
      expect(events.map((e) => e.type)).toEqual([
        "created",
        "submitted",
        "status_changed",
        "status_changed",
        "resubmitted",
      ]);
      expect(events.at(-1)).toMatchObject({ fromStatus: "needs_info", toStatus: "under_review" });
    });

    it("🔒 AC4 — only in such a status, and only the owner", async () => {
      const { c, caseId } = await caseAwaitingCustomer();
      const stranger = await customer();

      // The negative half: a stranger cannot edit a case that IS editable, so the
      // ownership check is doing work rather than being masked by the status one.
      const foreign = await app.inject({
        method: "PATCH",
        url: `/me/cases/${caseId}`,
        headers: { cookie: stranger.cookie },
        payload: { data: { case_full_name: "Someone else", case_item_reference: "SB-003" } },
      });
      expect(foreign.statusCode, "a foreign case reads as absent").toBe(404);

      // And the other half: back in a forward status, the owner cannot either.
      await app.inject({
        method: "POST",
        url: `/me/cases/${caseId}/submit`,
        headers: { cookie: c.cookie },
      });
      const locked = await app.inject({
        method: "PATCH",
        url: `/me/cases/${caseId}`,
        headers: { cookie: c.cookie },
        payload: { data: { case_full_name: "Ada Lovelace", case_item_reference: "SB-004" } },
      });
      expect(locked.statusCode, "under_review is not an awaits-customer status").toBe(409);
    });

    it("AC3/AC5 — configured, not hardcoded, and both surfaces read one predicate", async () => {
      const { c, officer, caseId } = await caseAwaitingCustomer();

      const mine = await app.inject({
        method: "GET",
        url: `/me/cases/${caseId}`,
        headers: { cookie: c.cookie },
      });
      const theirs = await app.inject({
        method: "GET",
        url: `/admin/cases/${caseId}`,
        headers: { cookie: officer.cookie },
      });
      expect(mine.json().editableByCustomer, "the applicant's view").toBe(true);
      expect(theirs.json().editableByCustomer, "and the operator's, from one predicate").toBe(true);

      /*
       * 🔴 AC3: take the flag OUT of the configuration and the same status stops
       * re-opening the case. Nothing about `needs_info` is special to the code —
       * a convention on the key would be invisible from the admin screen, and
       * "any backwards move re-opens" is wrong for triage between two internal
       * statuses.
       */
      const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "case_service" } });
      const config = type.config as { case: Record<string, unknown> };
      await prisma.contentType.update({
        where: { id: type.id },
        data: { config: { case: { ...config.case, awaitsCustomerStatuses: [] } } },
      });

      const afterUnconfiguring = await app.inject({
        method: "PATCH",
        url: `/me/cases/${caseId}`,
        headers: { cookie: c.cookie },
        payload: { data: { case_full_name: "Ada Lovelace", case_item_reference: "SB-005" } },
      });
      expect(afterUnconfiguring.statusCode, "the status is not special to the code").toBe(409);
      expect(
        (
          await app.inject({
            method: "GET",
            url: `/admin/cases/${caseId}`,
            headers: { cookie: officer.cookie },
          })
        ).json().editableByCustomer,
        "and both readers follow the configuration",
      ).toBe(false);
    });
  });
});
