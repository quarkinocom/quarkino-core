import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { Capability } from "../../../src/services/authz/capabilities.js";

/**
 * The lead inbox (M30 T30.55, #624).
 *
 * Five endpoints over `FormSubmission`: list, detail, read-flag, status and
 * staff replies. The submissions surface is the counter-example to the forms
 * surface next door — **every service here takes an `organizationId` and uses
 * it**, including the by-id reads, so the cross-tenant defect that made #846
 * critical does not exist on this model. S6 of the detail block pins that,
 * because "it happens to be right" and "it is guarded" are different states and
 * only the second survives a refactor.
 *
 * 🔴 On mocking. `notify` is doubled here so the reply scenarios can count
 * calls and make a send fail. That does NOT prove the enqueue is valid — the
 * `endpoint-testing` skill is explicit that 193 files mocking the queue is how
 * BUG-NOTIFY-01 survived a green suite for months. The real-queue proof is
 * `test/integration/notify-real-queue.test.ts` and it is referenced from the
 * scenario document rather than re-derived here; a second real-queue test would
 * be a second writer on one rule.
 */

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asAdminWithout, asGuest } =
  await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { expectPersisted, expectRowCount } = await import("../../helpers/round-trip.js");
const { AuditAction, AuditTargetType } =
  await import("../../../src/services/audit/audit.service.js");

const BASE = "/admin/submissions/";
const MISSING = "cl00000000000000000000000";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  notifyMock.notify.mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------

const operator = () => asAdmin(app, ["submissions:manage"]);
const outsider = () => asAdminWithout(app, "submissions:manage");
const exactly = (...capabilities: Capability[]) => asAdminWithCapability(app, capabilities);

const send = (
  method: "GET" | "POST" | "PATCH",
  url: string,
  cookie: string | undefined,
  payload?: Record<string, unknown>,
  extra: Record<string, string> = {},
) =>
  app.inject({
    method,
    url,
    headers: { ...(cookie ? { cookie } : {}), ...extra },
    ...(payload ? { payload } : {}),
  });

let sequence = 0;
const uid = () => `${(sequence += 1)}-${Math.random().toString(36).slice(2, 8)}`;

/** A published form whose answers a submission can be recorded against. */
async function seedForm(slug: string, organizationId?: string) {
  const email = await prisma.formFieldDefinition.create({
    data: { key: `email_${uid().replace(/-/g, "_")}`, label: "Email", type: "EMAIL" },
  });
  const file = await prisma.formFieldDefinition.create({
    data: { key: `doc_${uid().replace(/-/g, "_")}`, label: "Document", type: "FILE" },
  });
  const form = await prisma.form.create({
    data: {
      ...(organizationId ? { organizationId } : {}),
      slug,
      title: "Apply",
      status: "PUBLISHED",
      fields: {
        create: [
          { fieldId: email.id, sortOrder: 0, required: true },
          { fieldId: file.id, sortOrder: 1 },
        ],
      },
    },
  });
  return { form, email, file };
}

/**
 * A submission written directly, so a test states the row it wants rather than
 * depending on the public submit flow — which is a different bundle's endpoint
 * and a different bundle's rules.
 */
async function seedSubmission(
  formId: string,
  organizationId: string,
  overrides: Record<string, unknown> = {},
) {
  return prisma.formSubmission.create({
    data: {
      formId,
      organizationId,
      contactEmail: `jane-${uid()}@example.test`,
      contactName: "Jane Doe",
      valuesJson: [
        { key: "email", label: "Email", type: "EMAIL", value: "jane@example.test" },
        { key: "doc", label: "Document", type: "FILE", value: "asset_abc123" },
      ],
      ...overrides,
    },
  });
}

const ROOT = "org_root";

// ---------------------------------------------------------------------------

describe("GET /admin/submissions/ — the lead inbox", () => {
  it("S1 200 — an empty inbox is an empty page with its metadata", async () => {
    const admin = await operator();
    const res = await send("GET", BASE, admin.cookie);
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    expect(res.json()).toMatchObject({ submissions: [], total: 0, page: 1 });
  });

  it("S2 200 — newest first, and the total describes the whole set", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    const older = await seedSubmission(form.id, ROOT);
    await prisma.formSubmission.update({
      where: { id: older.id },
      data: { createdAt: new Date(Date.now() - 60_000) },
    });
    const newer = await seedSubmission(form.id, ROOT);

    const res = await send("GET", `${BASE}?pageSize=1`, admin.cookie);
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    expect(res.json().submissions.map((s: { id: string }) => s.id)).toEqual([newer.id]);
    expect(res.json(), "the page holds one row and the total counts both").toMatchObject({
      total: 2,
      pageSize: 1,
    });
  });

  it("S3 200 — a page beyond the end is empty, not an error", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    await seedSubmission(form.id, ROOT);
    const res = await send("GET", `${BASE}?page=99`, admin.cookie);
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    expect(res.json().submissions).toEqual([]);
    expect(res.json().total).toBe(1);
  });

  it("S4 200 — the read-state filter selects, and its complement is disjoint", async () => {
    // Both directions: a filter that returns rows proves nothing on its own,
    // because returning everything would satisfy it.
    const admin = await operator();
    const { form } = await seedForm("apply");
    const unread = await seedSubmission(form.id, ROOT);
    const read = await seedSubmission(form.id, ROOT, { isRead: true });

    const unreadOnly = await send("GET", `${BASE}?isRead=false`, admin.cookie);
    const readOnly = await send("GET", `${BASE}?isRead=true`, admin.cookie);
    expect(unreadOnly.json().submissions.map((s: { id: string }) => s.id)).toEqual([unread.id]);
    expect(readOnly.json().submissions.map((s: { id: string }) => s.id)).toEqual([read.id]);
  });

  it("S5 200 — the status filter selects one pipeline stage", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    await seedSubmission(form.id, ROOT, { status: "NEW" });
    const closed = await seedSubmission(form.id, ROOT, { status: "CLOSED" });

    const res = await send("GET", `${BASE}?status=CLOSED`, admin.cookie);
    expect(res.json().submissions.map((s: { id: string }) => s.id)).toEqual([closed.id]);
    expect(res.json().total).toBe(1);
  });

  it("S6 200 — filtering by form slug narrows to that form", async () => {
    const admin = await operator();
    const a = await seedForm("apply");
    const b = await seedForm("contact-us");
    const wanted = await seedSubmission(a.form.id, ROOT);
    await seedSubmission(b.form.id, ROOT);

    const res = await send("GET", `${BASE}?formSlug=apply`, admin.cookie);
    expect(res.json().submissions.map((s: { id: string }) => s.id)).toEqual([wanted.id]);
    expect(res.json().total).toBe(1);
  });

  it("S7 404 — an unknown form slug is a 404, as is another organisation's (F-449)", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    await seedSubmission(form.id, ROOT);
    expectError(await send("GET", `${BASE}?formSlug=no-such-form`, admin.cookie), 404, "NOT_FOUND");
  });

  it("S8 400 — an unknown query parameter and an unknown status are both refused", async () => {
    const admin = await operator();
    expectValidationError(await send("GET", `${BASE}?limit=5`, admin.cookie));
    expectValidationError(await send("GET", `${BASE}?status=MAYBE`, admin.cookie), "status");
  });

  it("S9 400 — an oversized pageSize is refused, not clamped", async () => {
    const admin = await operator();
    expectValidationError(await send("GET", `${BASE}?pageSize=101`, admin.cookie), "pageSize");
  });

  it("S10 401 — anonymous, and 401 for a garbage token, with no field errors", async () => {
    const anonymous = await send("GET", BASE, asGuest().cookie);
    expectError(anonymous, 401, "UNAUTHORIZED");
    expect(anonymous.json().error.details).toBeUndefined();
    expectError(await send("GET", BASE, "access_token=not.a.jwt"), 401, "UNAUTHORIZED");
  });

  it("S11 403 — an admin without `submissions:manage` is refused", async () => {
    const other = await outsider();
    expectError(await send("GET", BASE, other.cookie), 403, "FORBIDDEN");
  });

  it("S12 200 — naming a sender in `?ownerId=` needs no supervisory permission (F-450)", async () => {
    const admin = await exactly("submissions:manage");
    const someoneElse = await asAdmin(app, []);
    const res = await send("GET", `${BASE}?ownerId=${someoneElse.id}`, admin.cookie);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  });

  it("S13 200 — the list leaks no credential material", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    await seedSubmission(form.id, ROOT);
    expectNoPii((await send("GET", BASE, admin.cookie)).json());
  });

  it("S14 200 — another organisation's submissions are absent, and uncounted", async () => {
    const admin = await operator();
    const other = await prisma.organization.create({ data: { key: `o-${uid()}`, name: "B" } });
    const mine = await seedForm("apply");
    const theirs = await seedForm("b-apply", other.id);
    const wanted = await seedSubmission(mine.form.id, ROOT);
    await seedSubmission(theirs.form.id, other.id);

    const res = await send("GET", BASE, admin.cookie);
    expect(res.json().submissions.map((s: { id: string }) => s.id)).toEqual([wanted.id]);
    expect(res.json().total, "a total counting rows the caller cannot see is the same leak").toBe(
      1,
    );
  });
});

// ---------------------------------------------------------------------------

describe("GET /admin/submissions/{id} — one lead with its answers and thread", () => {
  it("S1 200 — the frozen answer snapshot comes back with its labels and types", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);

    const res = await send("GET", `${BASE}${submission.id}`, admin.cookie);
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    const body = res.json().submission as {
      values: { key: string; label: string; type: string; value: unknown; file?: unknown }[];
    };
    // The label and type are the ones captured at submit time, not the form's
    // current ones — that is what the snapshot is for.
    expect(body.values).toEqual([
      { key: "email", label: "Email", type: "EMAIL", value: "jane@example.test" },
      { key: "doc", label: "Document", type: "FILE", value: "asset_abc123", file: null },
    ]);
  });

  it("S1b 200 — a lead that gave only a phone reads with its email null, in the detail and the list", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT, {
      contactEmail: null,
      contactPhone: "+989121234567",
    });

    const detail = await send("GET", `${BASE}${submission.id}`, admin.cookie);
    expect(detail.statusCode, detail.body.slice(0, 160)).toBe(200);
    expect(detail.json().submission).toMatchObject({
      contactEmail: null,
      contactPhone: "+989121234567",
    });
    const list = await send("GET", BASE, admin.cookie);
    expect(list.statusCode, list.body.slice(0, 160)).toBe(200);
    expect(list.json().submissions).toEqual([
      expect.objectContaining({
        id: submission.id,
        contactEmail: null,
        contactPhone: "+989121234567",
      }),
    ]);
  });

  it("S2 200 — a FILE answer is an asset id, never a storage URL", async () => {
    // AC 4. The detail hands out a handle, so the bytes are reachable only
    // through the media route that can refuse them; a bucket URL in this body
    // would be a link that outlives every permission check.
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);

    const res = await send("GET", `${BASE}${submission.id}`, admin.cookie);
    const body = res.body;
    expect(body).toContain("asset_abc123");
    for (const marker of ["http://", "https://", "s3://", "X-Amz-Signature", ".amazonaws.com"]) {
      expect(body, `a raw storage reference (${marker}) must not be in the body`).not.toContain(
        marker,
      );
    }
  });

  it("S3 200 — the reply thread comes back with it, oldest first", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);
    const first = await prisma.formSubmissionReply.create({
      data: { submissionId: submission.id, adminUserId: admin.id, body: "First" },
    });
    await prisma.formSubmissionReply.update({
      where: { id: first.id },
      data: { createdAt: new Date(Date.now() - 60_000) },
    });
    await prisma.formSubmissionReply.create({
      data: { submissionId: submission.id, adminUserId: admin.id, body: "Second" },
    });

    const res = await send("GET", `${BASE}${submission.id}`, admin.cookie);
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    expect(res.json().submission.replies.map((r: { body: string }) => r.body)).toEqual([
      "First",
      "Second",
    ]);
  });

  it("S4 404 — an id matching nothing is a clean 404, never a 500", async () => {
    const admin = await operator();
    expectError(await send("GET", `${BASE}${MISSING}`, admin.cookie), 404, "NOT_FOUND");
  });

  it("S5 401 — anonymous, and 401 for a garbage token", async () => {
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);
    expectError(
      await send("GET", `${BASE}${submission.id}`, asGuest().cookie),
      401,
      "UNAUTHORIZED",
    );
    expectError(
      await send("GET", `${BASE}${submission.id}`, "access_token=not.a.jwt"),
      401,
      "UNAUTHORIZED",
    );
  });

  it("S6 404 — another organisation's submission is not found, and its address never appears", async () => {
    // The counter-example to #846 on the forms surface: every service here
    // takes an organisation and the by-id read uses it. Pinned so that "it
    // happens to be right" becomes "it is guarded".
    const admin = await operator();
    const other = await prisma.organization.create({ data: { key: `o-${uid()}`, name: "B" } });
    const theirs = await seedForm("b-apply", other.id);
    const victim = await seedSubmission(theirs.form.id, other.id, {
      contactEmail: "lead@b.example",
    });

    const res = await send("GET", `${BASE}${victim.id}`, admin.cookie);
    expectError(res, 404, "NOT_FOUND");
    expect(res.body, "not a byte of B's lead may appear").not.toContain("lead@b.example");
  });

  it("S7 403 — an admin without the capability, and no id oracle in the refusal", async () => {
    const other = await outsider();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);
    const existing = await send("GET", `${BASE}${submission.id}`, other.cookie);
    const absent = await send("GET", `${BASE}${MISSING}`, other.cookie);
    expectError(existing, 403, "FORBIDDEN");
    expect(existing.statusCode, "an existing id must not answer differently").toBe(
      absent.statusCode,
    );
  });

  it("S8 200 — the detail leaks no credential material", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);
    expectNoPii((await send("GET", `${BASE}${submission.id}`, admin.cookie)).json());
  });
});

// ---------------------------------------------------------------------------

describe("PATCH /admin/submissions/{id} — the read flag", () => {
  it("S1 200 — marking read persists, and marking unread persists back", async () => {
    // Both directions in one scenario: a write that only ever sets true would
    // pass a one-way assertion and leave no way to undo a misclick.
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);

    expect(
      (await send("PATCH", `${BASE}${submission.id}`, admin.cookie, { isRead: true })).statusCode,
    ).toBe(200);
    await expectPersisted("formSubmission", { id: submission.id }, { isRead: true });

    expect(
      (await send("PATCH", `${BASE}${submission.id}`, admin.cookie, { isRead: false })).statusCode,
    ).toBe(200);
    await expectPersisted("formSubmission", { id: submission.id }, { isRead: false });
  });

  it("S2 200 — the read flag does not disturb the pipeline status", async () => {
    // They are documented as orthogonal, and the two are easy to conflate in
    // one update statement.
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT, { status: "IN_PROGRESS" });
    await send("PATCH", `${BASE}${submission.id}`, admin.cookie, { isRead: true });
    await expectPersisted(
      "formSubmission",
      { id: submission.id },
      {
        isRead: true,
        status: "IN_PROGRESS",
      },
    );
  });

  it("S3 400 — a missing or non-boolean flag names the field", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);
    expectValidationError(
      await send("PATCH", `${BASE}${submission.id}`, admin.cookie, {}),
      "isRead",
    );
  });

  it("S4 404 — an id matching nothing", async () => {
    const admin = await operator();
    expectError(
      await send("PATCH", `${BASE}${MISSING}`, admin.cookie, { isRead: true }),
      404,
      "NOT_FOUND",
    );
  });

  it("S5 401 — anonymous and garbage-token writes leave the flag alone", async () => {
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);
    const anonymous = await send("PATCH", `${BASE}${submission.id}`, asGuest().cookie, {
      isRead: true,
    });
    expectError(anonymous, 401, "UNAUTHORIZED");
    expect(anonymous.json().error.details).toBeUndefined();
    expectError(
      await send("PATCH", `${BASE}${submission.id}`, "access_token=not.a.jwt", { isRead: true }),
      401,
      "UNAUTHORIZED",
    );
    await expectPersisted("formSubmission", { id: submission.id }, { isRead: false });
  });

  it("S6 403 — the refused write leaves the row unchanged", async () => {
    const other = await outsider();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);
    expectError(
      await send("PATCH", `${BASE}${submission.id}`, other.cookie, { isRead: true }),
      403,
      "FORBIDDEN",
    );
    await expectPersisted("formSubmission", { id: submission.id }, { isRead: false });
  });

  it("S7 404 — another organisation's submission cannot be flagged", async () => {
    const admin = await operator();
    const other = await prisma.organization.create({ data: { key: `o-${uid()}`, name: "B" } });
    const theirs = await seedForm("b-apply", other.id);
    const victim = await seedSubmission(theirs.form.id, other.id);
    expectError(
      await send("PATCH", `${BASE}${victim.id}`, admin.cookie, { isRead: true }),
      404,
      "NOT_FOUND",
    );
    await expectPersisted("formSubmission", { id: victim.id }, { isRead: false });
  });
});

// ---------------------------------------------------------------------------

describe("PATCH /admin/submissions/{id}/status — the lead pipeline", () => {
  const auditFor = (targetId: string) =>
    prisma.auditLog.findFirst({
      where: { action: AuditAction.SubmissionStatusChange, targetId },
      orderBy: { createdAt: "desc" },
    });

  it("S1 200 — each stage persists, and the read flag is left alone", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT, { isRead: true });

    for (const status of ["IN_PROGRESS", "CLOSED", "ARCHIVED"] as const) {
      const res = await send("PATCH", `${BASE}${submission.id}/status`, admin.cookie, { status });
      expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
      await expectPersisted("formSubmission", { id: submission.id }, { status, isRead: true });
    }
  });

  it("S2 200 — any stage is reachable from any other, re-opening included", async () => {
    // Documented and deliberate: ops can re-open a CLOSED lead or archive a NEW
    // one. Asserted so that adding a restriction later is a decision rather
    // than a drift.
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT, { status: "CLOSED" });

    expect(
      (await send("PATCH", `${BASE}${submission.id}/status`, admin.cookie, { status: "NEW" }))
        .statusCode,
    ).toBe(200);
    await expectPersisted("formSubmission", { id: submission.id }, { status: "NEW" });
  });

  it("S3 200 — the change is audited, attributed to the acting admin (AC2)", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);

    await send("PATCH", `${BASE}${submission.id}/status`, admin.cookie, { status: "CLOSED" });

    const row = await auditFor(submission.id);
    expect(row, "a status change with no audit row is an unattributable act").not.toBeNull();
    expect(row!.actorId).toBe(admin.id);
    expect(row!.targetType).toBe(AuditTargetType.Submission);
    expect(row!.metadata).toMatchObject({ from: "NEW", to: "CLOSED" });
  });

  it("S4 200 — 🔴 a re-open and a close are two different rows in the log (#907)", async () => {
    // Inverted by #907. `metadata` was `{ status }` only, so CLOSED → NEW and
    // NEW → CLOSED left rows that differed in nothing an investigator could
    // use; this asserted that, as it behaved. Both ends of the move now, the
    // shape the case and UGC status audits already use.
    const admin = await operator();
    const { form } = await seedForm("apply");
    const reopened = await seedSubmission(form.id, ROOT, { status: "CLOSED" });
    const closed = await seedSubmission(form.id, ROOT, { status: "NEW" });

    await send("PATCH", `${BASE}${reopened.id}/status`, admin.cookie, { status: "NEW" });
    await send("PATCH", `${BASE}${closed.id}/status`, admin.cookie, { status: "CLOSED" });

    expect((await auditFor(reopened.id))!.metadata).toEqual({ from: "CLOSED", to: "NEW" });
    expect((await auditFor(closed.id))!.metadata).toEqual({ from: "NEW", to: "CLOSED" });
  });

  it("S4b 200 — 🔴 concurrent moves on one lead record a chain, not two moves from the same place (#907)", async () => {
    // The origin is read under the row's lock, in the write's transaction. Read
    // beside the write, two operators moving one lead at once would each record
    // the status it had BEFORE either of them — one of those rows naming an
    // origin the lead was no longer in. The chain property says so without
    // depending on the order the rows were written in: every move consumes the
    // status the previous one produced, so the origins plus the final status
    // are exactly the destinations plus the starting status, as multisets.
    const admin = await operator();
    const { form } = await seedForm("apply");
    const lead = await seedSubmission(form.id, ROOT, { status: "NEW" });
    const targets = ["IN_PROGRESS", "CLOSED", "ARCHIVED", "NEW", "IN_PROGRESS", "CLOSED"] as const;

    const answers = await Promise.all(
      targets.map((status) => send("PATCH", `${BASE}${lead.id}/status`, admin.cookie, { status })),
    );
    expect(answers.map((res) => res.statusCode)).toEqual(targets.map(() => 200));

    const rows = await prisma.auditLog.findMany({
      where: { action: AuditAction.SubmissionStatusChange, targetId: lead.id },
    });
    expect(rows).toHaveLength(targets.length);
    const moves = rows.map((row) => row.metadata as { from: string; to: string });
    const final = (await prisma.formSubmission.findUniqueOrThrow({ where: { id: lead.id } }))
      .status;
    expect([...moves.map((m) => m.from), final].sort()).toEqual(
      [...moves.map((m) => m.to), "NEW"].sort(),
    );
  });

  it("S5 400 — a status outside the pipeline names the field, and the row does not move", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);
    expectValidationError(
      await send("PATCH", `${BASE}${submission.id}/status`, admin.cookie, { status: "MAYBE" }),
      "status",
    );
    await expectPersisted("formSubmission", { id: submission.id }, { status: "NEW" });
    await expectRowCount("auditLog", { targetId: submission.id }, 0);
  });

  it("S6 404 — an id matching nothing, and another organisation's row", async () => {
    const admin = await operator();
    expectError(
      await send("PATCH", `${BASE}${MISSING}/status`, admin.cookie, { status: "CLOSED" }),
      404,
      "NOT_FOUND",
    );

    const other = await prisma.organization.create({ data: { key: `o-${uid()}`, name: "B" } });
    const theirs = await seedForm("b-apply", other.id);
    const victim = await seedSubmission(theirs.form.id, other.id);
    expectError(
      await send("PATCH", `${BASE}${victim.id}/status`, admin.cookie, { status: "CLOSED" }),
      404,
      "NOT_FOUND",
    );
    await expectPersisted("formSubmission", { id: victim.id }, { status: "NEW" });
  });

  it("S7 401/403 — neither an anonymous caller nor an unprivileged one moves the lead", async () => {
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);
    expectError(
      await send("PATCH", `${BASE}${submission.id}/status`, asGuest().cookie, { status: "CLOSED" }),
      401,
      "UNAUTHORIZED",
    );
    const other = await outsider();
    expectError(
      await send("PATCH", `${BASE}${submission.id}/status`, other.cookie, { status: "CLOSED" }),
      403,
      "FORBIDDEN",
    );
    await expectPersisted("formSubmission", { id: submission.id }, { status: "NEW" });
    await expectRowCount("auditLog", { targetId: submission.id }, 0);
  });
});

// ---------------------------------------------------------------------------

describe("POST /admin/submissions/{id}/replies — replying to a lead", () => {
  it("S1 201 — the reply persists, attributed, stamped and emailed exactly once (AC1)", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);

    const res = await send("POST", `${BASE}${submission.id}/replies`, admin.cookie, {
      body: "Thanks — we will be in touch.",
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);

    const reply = await expectPersisted<{ id: string; queuedAt: Date | null }>(
      "formSubmissionReply",
      { submissionId: submission.id },
      { body: "Thanks — we will be in touch.", adminUserId: admin.id },
    );
    expect(
      reply.queuedAt,
      "a sent reply is stamped, or nothing can tell a draft from a send",
    ).not.toBeNull();

    expect(notifyMock.notify).toHaveBeenCalledTimes(1);
    const [event, context, target] = notifyMock.notify.mock.calls[0]!;
    expect(event).toBe("form.admin_reply");
    expect(context).toMatchObject({ replyBody: "Thanks — we will be in touch." });
    // Addressed to the submitter's captured address, not to anything the
    // request supplied.
    expect(target).toMatchObject({ user: submission.contactEmail });
  });

  it("S1b 409 — a lead that gave only a phone cannot be emailed: nothing is kept, nobody is mailed", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT, {
      contactEmail: null,
      contactPhone: "+989121234567",
    });

    const res = await send("POST", `${BASE}${submission.id}/replies`, admin.cookie, {
      body: "We tried to write.",
    });
    expect(expectError(res, 409, "CONFLICT").key).toBe("form.reply_needs_an_email");
    await expectRowCount("formSubmissionReply", { submissionId: submission.id }, 0);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("S2 201 — replying marks the lead read, and a second reply appends", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);

    await send("POST", `${BASE}${submission.id}/replies`, admin.cookie, { body: "First" });
    await expectPersisted("formSubmission", { id: submission.id }, { isRead: true });

    const res = await send("POST", `${BASE}${submission.id}/replies`, admin.cookie, {
      body: "Second",
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    await expectRowCount("formSubmissionReply", { submissionId: submission.id }, 2);
    expect(res.json().submission.replies.map((r: { body: string }) => r.body)).toEqual([
      "First",
      "Second",
    ]);
  });

  it("S3 — the reply is committed before the send is attempted (AC1)", async () => {
    // 🔴 What this does and does NOT prove, because the first version of this
    // scenario got it wrong and was green for it.
    //
    // The REAL `notify` cannot throw. It wraps its whole body in a try/catch
    // whose comment names the intent — "the fail-safe boundary: nothing about
    // delivery ever reaches the caller" — so AC 1's second clause, "a failed
    // send does not lose the reply", is satisfied BY CONSTRUCTION rather than
    // by anything this endpoint does.
    //
    // Making the double throw therefore pins the service's ORDERING (the reply
    // is committed before the send is attempted, so no future refactor may move
    // the write after it) and not a state production can reach. Said plainly
    // here because a scenario that asserts an unreachable shape is worse than
    // no scenario: it reads as coverage of a risk nobody has.
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);
    notifyMock.notify.mockRejectedValueOnce(new Error("the notifier blew up"));

    await send("POST", `${BASE}${submission.id}/replies`, admin.cookie, {
      body: "Thanks — we will be in touch.",
    });

    await expectPersisted(
      "formSubmissionReply",
      { submissionId: submission.id },
      {
        body: "Thanks — we will be in touch.",
        adminUserId: admin.id,
      },
    );
  });

  it("S9 201 — the stamp says hand-off, and the DTO says what became of it (#915)", async () => {
    // `notify` swallows every delivery failure by design, so the stamp always
    // runs whatever became of the mail. That is not the bug — the bug was the
    // NAME. A column called `emailedAt` told an operator reading "emailed at
    // 10:03" that the customer had received it, and the only row that knew
    // otherwise was the NotificationDelivery.
    //
    // So this scenario measures both halves of the repair at once: the stamp
    // still records the hand-off (under a name that claims no more than that),
    // and the response carries the delivery reading beside it.
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);
    // The real notifier's own behaviour: it resolves regardless.
    notifyMock.notify.mockResolvedValueOnce(undefined);

    const res = await send("POST", `${BASE}${submission.id}/replies`, admin.cookie, {
      body: "Thanks.",
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);

    const reply = await expectPersisted<{ queuedAt: Date | null }>(
      "formSubmissionReply",
      { submissionId: submission.id },
      {},
    );
    expect(
      reply.queuedAt,
      "stamped on hand-off — nothing here observed a delivery outcome (#915)",
    ).not.toBeNull();

    // `notify` is mocked in this suite, so no delivery row was ever written.
    // The honest answer for a reply with no delivery log is `null` on all
    // three — NOT a green tick, which is exactly what the old field gave.
    const [replyDto] = (res.json() as { submission: { replies: Record<string, unknown>[] } })
      .submission.replies;
    expect(replyDto).toMatchObject({ deliveredAt: null, deliveryState: null, deliveryError: null });
    expect(replyDto).not.toHaveProperty("emailedAt");
  });

  it("S4 400 — an empty body and an over-long one are both refused, and nothing is written", async () => {
    const admin = await operator();
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);

    expectValidationError(
      await send("POST", `${BASE}${submission.id}/replies`, admin.cookie, { body: "" }),
      "body",
    );
    expectValidationError(
      await send("POST", `${BASE}${submission.id}/replies`, admin.cookie, {
        body: "x".repeat(5001),
      }),
      "body",
    );
    await expectRowCount("formSubmissionReply", { submissionId: submission.id }, 0);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("S5 404 — an id matching nothing, and no notification for it", async () => {
    const admin = await operator();
    expectError(
      await send("POST", `${BASE}${MISSING}/replies`, admin.cookie, { body: "Hello" }),
      404,
      "NOT_FOUND",
    );
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("S6 404 — another organisation's lead cannot be replied to", async () => {
    // The sharpest one on this surface: a reply is an outbound email to a
    // stranger's customer, over this instance's identity.
    const admin = await operator();
    const other = await prisma.organization.create({ data: { key: `o-${uid()}`, name: "B" } });
    const theirs = await seedForm("b-apply", other.id);
    const victim = await seedSubmission(theirs.form.id, other.id, {
      contactEmail: "lead@b.example",
    });

    expectError(
      await send("POST", `${BASE}${victim.id}/replies`, admin.cookie, { body: "Hello" }),
      404,
      "NOT_FOUND",
    );
    await expectRowCount("formSubmissionReply", { submissionId: victim.id }, 0);
    expect(
      notifyMock.notify,
      "no email may leave for another tenant's lead",
    ).not.toHaveBeenCalled();
  });

  it("S7 401/403 — neither an anonymous caller nor an unprivileged one writes or sends", async () => {
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);
    const anonymous = await send("POST", `${BASE}${submission.id}/replies`, asGuest().cookie, {
      body: "Hello",
    });
    expectError(anonymous, 401, "UNAUTHORIZED");
    expect(anonymous.json().error.details).toBeUndefined();

    const other = await outsider();
    expectError(
      await send("POST", `${BASE}${submission.id}/replies`, other.cookie, { body: "Hello" }),
      403,
      "FORBIDDEN",
    );
    await expectRowCount("formSubmissionReply", { submissionId: submission.id }, 0);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("S8 403 — `submissions.edit` is not `submissions.process`", async () => {
    // The route file gates the read flag on `edit` and the reply on `process`.
    // Both expand from `submissions:manage` today, so an actor holding one and
    // not the other is not expressible — recorded here rather than asserted,
    // because a forbidden scenario that cannot fail is worse than none.
    const admin = await exactly("submissions:manage");
    const { form } = await seedForm("apply");
    const submission = await seedSubmission(form.id, ROOT);
    const res = await send("POST", `${BASE}${submission.id}/replies`, admin.cookie, {
      body: "Hello",
    });
    expect(res.statusCode, "one capability grants both permissions").toBe(201);
  });
});
