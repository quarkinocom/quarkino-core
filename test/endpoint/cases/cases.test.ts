import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — the customer side of the case CRM (M30 T30.23).
 *   POST /cases/track          → docs/endpoints/scenarios/cases/POST_cases_track.md
 *   GET|POST /me/cases/        → …/GET_me_cases.md, POST_me_cases.md
 *   GET|PATCH /me/cases/{id}   → …/GET_me_cases_id.md, PATCH_me_cases_id.md
 *   POST /me/cases/{id}/submit → …/POST_me_cases_id_submit.md
 *
 * Case statuses are CONFIGURED per content type, so the transitions are data
 * rather than code and the fixtures below carry their own status list. The
 * end-to-end walk lives in `test/integration/me-cases.test.ts` and
 * `case-e2e.test.ts`; what is asserted here is the contract at each endpoint.
 *
 * 🔴 The sharp one is the public tracker. `caseTrackSchema` declares its
 * timeline items as `{ type: "object", additionalProperties: true }`, so
 * Fastify strips NOTHING from them — and a `CaseEvent` row carries `note`,
 * `actorId`, `fromStatus` and `metadata`. The only thing keeping an operator's
 * note off an unauthenticated page is the explicit three-field map in
 * `trackCase`, which is why the leak assertion is over the whole serialised
 * body rather than key by key.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");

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

const unique = () => Math.random().toString(36).slice(2, 10);

function caseConfig(guestTracking: boolean) {
  return {
    case: {
      enabled: true,
      label: "Migration case",
      formSlug: "intake",
      statuses: ["draft", "submitted", "approved"],
      initialStatus: "draft",
      transitions: { draft: ["submitted"], submitted: ["approved"] },
      guestTracking,
    },
  };
}

/**
 * The intake form the case config names — one required text field.
 *
 * Idempotent, because `Form.slug` is unique and every case type in this file
 * names the same form. A second call reuses the first form rather than failing
 * on the constraint, which is what lets one test open two cases.
 */
async function intakeForm(): Promise<string> {
  const existing = await prisma.form.findUnique({
    where: { slug: "intake" },
    include: { fields: { include: { field: true }, orderBy: { sortOrder: "asc" } } },
  });
  if (existing?.fields[0]) return existing.fields[0].field.key;

  const field = await prisma.formFieldDefinition.create({
    data: {
      key: `full_name_${unique()}`,
      label: "Full name",
      type: "TEXT",
      requiredByDefault: true,
    },
  });
  await prisma.form.create({
    data: {
      slug: "intake",
      title: "Intake",
      status: "PUBLISHED",
      fields: { create: [{ fieldId: field.id, sortOrder: 0, required: true }] },
    },
  });
  return field.key;
}

/** A case-enabled content type with one published entry to open a case against. */
async function caseEntry(guestTracking = true) {
  const type = await prisma.contentType.create({
    data: {
      key: `program-${unique()}`,
      name: "Program",
      kind: "COLLECTION",
      config: caseConfig(guestTracking),
    },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "Study visa",
      slug: `study-${unique()}`,
      status: "PUBLISHED",
      data: {},
    },
  });
  return { type, entry };
}

const open = (cookie: string | undefined, body: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: "/me/cases",
    payload: body,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const listCases = (cookie?: string, query = "") =>
  app.inject({
    method: "GET",
    url: `/me/cases${query}`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const readCase = (cookie: string | undefined, id: string) =>
  app.inject({
    method: "GET",
    url: `/me/cases/${id}`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const editCase = (cookie: string | undefined, id: string, data: unknown) =>
  app.inject({
    method: "PATCH",
    url: `/me/cases/${id}`,
    payload: { data },
    ...(cookie ? { headers: { cookie } } : {}),
  });

const submitCase = (cookie: string | undefined, id: string) =>
  app.inject({
    method: "POST",
    url: `/me/cases/${id}/submit`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const track = (body: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/cases/track", payload: body });

/** A draft case belonging to `cookie`'s owner, with its intake answered. */
async function draft(cookie: string, guestTracking = true) {
  const nameKey = await intakeForm();
  const { type, entry } = await caseEntry(guestTracking);
  const res = await open(cookie, {
    type: type.key,
    slug: entry.slug,
    data: { [nameKey]: "Sofia Rossi" },
  });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
  return { ...res.json(), nameKey, type, entry } as {
    id: string;
    status: string;
    trackingCode: string;
    nameKey: string;
    type: { id: string; key: string };
    entry: { id: string; slug: string };
  };
}

const SUMMARY_KEYS = [
  "createdAt",
  "data",
  "entryId",
  "id",
  "status",
  "submittedAt",
  "trackingCode",
  "updatedAt",
];

describe("POST /me/cases/ — open a case", () => {
  it("S1 201 round-trip — the case is the caller's, in the configured initial status", async () => {
    const user = await asUser(app);
    const nameKey = await intakeForm();
    const { type, entry } = await caseEntry();

    const res = await open(user.cookie, {
      type: type.key,
      slug: entry.slug,
      data: { [nameKey]: "Sofia Rossi" },
    });

    expect(res.statusCode).toBe(201);
    // `draft` comes from the CONTENT TYPE's config, not from a constant — the
    // whole point of the design is that the statuses are data.
    expect(res.json().status).toBe("draft");
    await expectPersisted(
      "case",
      { id: res.json().id },
      { userId: user.id, status: "draft", entryId: entry.id, submittedAt: null },
    );
    expect(Object.keys(res.json()).sort()).toEqual(SUMMARY_KEYS);
  });

  it("S2 201 — opening records a `created` event naming the caller", async () => {
    const user = await asUser(app);
    const opened = await draft(user.cookie);

    const event = await prisma.caseEvent.findFirstOrThrow({ where: { caseId: opened.id } });
    expect(event).toMatchObject({ type: "created", toStatus: "draft", actorId: user.id });
  });

  it("S3 422 — the intake form's required field is enforced", async () => {
    const user = await asUser(app);
    await intakeForm();
    const { type, entry } = await caseEntry();

    const res = await open(user.cookie, { type: type.key, slug: entry.slug, data: {} });
    expect(res.statusCode).toBe(422);
    expect(await prisma.case.count({ where: { userId: user.id } })).toBe(0);
  });

  it("S4 404 — a DIFFERENT input: an unknown type, and an unknown slug", async () => {
    const user = await asUser(app);
    await intakeForm();
    const { type, entry } = await caseEntry();

    expectError(await open(user.cookie, { type: "no-such-type", slug: entry.slug }), 404);
    expectError(await open(user.cookie, { type: type.key, slug: "no-such-entry" }), 404);
  });

  it("S5 404 🔴 — an entry that is not published cannot be opened against", async () => {
    // A draft programme is not offered yet. Opening a case against one would
    // create a case whose subject nobody has agreed to publish.
    const user = await asUser(app);
    await intakeForm();
    const { type } = await caseEntry();
    const unpublished = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Not yet",
        slug: `hidden-${unique()}`,
        status: "DRAFT",
        data: {},
      },
    });

    expectError(await open(user.cookie, { type: type.key, slug: unpublished.slug }), 404);
  });

  it("S6 400 — a content type that is not a case type", async () => {
    const user = await asUser(app);
    const plain = await prisma.contentType.create({
      data: { key: `plain-${unique()}`, name: "Plain", kind: "COLLECTION", config: {} },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: plain.id,
        title: "Article",
        slug: `article-${unique()}`,
        status: "PUBLISHED",
        data: {},
      },
    });

    expectError(await open(user.cookie, { type: plain.key, slug: entry.slug }), 400);
  });

  it("S7 400 — the body is closed and its required fields are named", async () => {
    const user = await asUser(app);
    expectValidationError(await open(user.cookie, { slug: "x" }), "type");
    expectValidationError(await open(user.cookie, { type: "x" }), "slug");
    expectValidationError(await open(user.cookie, { type: "x", slug: "y", userId: "someone" }));
  });

  it("S8 401 — no credentials, whatever the body", async () => {
    const envelope = expectError(await open(undefined, { not: "a case" }), 401, "UNAUTHORIZED");
    expect(envelope.details?.fields, "the guard runs before the schema does").toBeUndefined();
  });
});

describe("GET /me/cases/ — my cases", () => {
  it("S1 200 — the list carries summaries and page meta, and never the case data", async () => {
    const user = await asUser(app);
    await draft(user.cookie);

    const body = (await listCases(user.cookie)).json();
    expect(body).toMatchObject({ total: 1, page: 1 });
    // `data` is the person's answers to an intake form — a list view has no
    // business carrying them, and the list schema omits the field.
    expect(body.cases[0]).not.toHaveProperty("data");
    expect(Object.keys(body.cases[0]).sort()).toEqual(SUMMARY_KEYS.filter((k) => k !== "data"));
  });

  it("S2 200 🔴 — the list is scoped to the caller, count included (AC3)", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    await draft(owner.cookie);

    const body = (await listCases(stranger.cookie)).json();
    expect(body.cases).toEqual([]);
    expect(body.total, "the count must be scoped too, not just the rows").toBe(0);
  });

  it("S3 200 — a DIFFERENT input: an account with no cases", async () => {
    const user = await asUser(app);
    expect((await listCases(user.cookie)).json()).toMatchObject({ cases: [], total: 0 });
  });

  it("S4 200 — pagination bounds", async () => {
    const user = await asUser(app);
    await draft(user.cookie);
    await draft(user.cookie);

    const first = (await listCases(user.cookie, "?page=1&pageSize=1")).json();
    expect(first.cases).toHaveLength(1);
    expect(first.total).toBe(2);
    expect((await listCases(user.cookie, "?page=99&pageSize=1")).json().cases).toEqual([]);
  });

  it("S5 400 — the query is closed", async () => {
    const user = await asUser(app);
    expectValidationError(await listCases(user.cookie, "?nonsense=1"));
  });

  it("S6 401 — no credentials, then a garbage token", async () => {
    expectError(await listCases(), 401, "UNAUTHORIZED");
    expectError(
      await app.inject({
        method: "GET",
        url: "/me/cases",
        headers: { authorization: "Bearer not-a-token" },
      }),
      401,
    );
  });

  it("S7 200 — a person's own case list is never cached", async () => {
    const user = await asUser(app);
    expect((await listCases(user.cookie)).headers["cache-control"]).toBe("private, no-store");
  });
});

describe("GET /me/cases/{id} — one of my cases", () => {
  it("S1 200 — the detail adds the timeline and a document summary", async () => {
    const user = await asUser(app);
    const opened = await draft(user.cookie);

    const body = (await readCase(user.cookie, opened.id)).json();
    expect(body.id).toBe(opened.id);
    expect(Array.isArray(body.timeline)).toBe(true);
    expect(body.timeline[0]).toMatchObject({ type: "created" });
    expect(body).toHaveProperty("documents");
  });

  it("S2 404 🔴 — a stranger's case id, with no field of it in the body (AC3)", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const opened = await draft(owner.cookie);

    const res = await readCase(stranger.cookie, opened.id);

    // 404, never 403: a 403 would confirm the id names a case.
    expectError(res, 404);
    // And the refusal must carry nothing of the case it refused.
    for (const field of [opened.trackingCode, "Sofia Rossi", opened.entry.id]) {
      expect(res.body, `"${field}" leaked into a refusal`).not.toContain(field);
    }
  });

  it("S3 404 — an id nobody has", async () => {
    const user = await asUser(app);
    expectError(await readCase(user.cookie, "not-a-real-id"), 404);
  });

  it("S4 401 — no credentials", async () => {
    const user = await asUser(app);
    const opened = await draft(user.cookie);
    expectError(await readCase(undefined, opened.id), 401);
  });

  it("S5 200 — the caller's own answers come back, and no credential material", async () => {
    const user = await asUser(app);
    const opened = await draft(user.cookie);
    const res = await readCase(user.cookie, opened.id);
    expect(res.json().data[opened.nameKey]).toBe("Sofia Rossi");
    expectNoPii(res.json());
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });
});

describe("PATCH /me/cases/{id} — edit a case that has not been submitted", () => {
  it("S1 200 round-trip — the answers are replaced and read back (AC1)", async () => {
    const user = await asUser(app);
    const opened = await draft(user.cookie);

    const res = await editCase(user.cookie, opened.id, { [opened.nameKey]: "Sofia Bianchi" });

    expect(res.statusCode).toBe(200);
    expect(res.json().data[opened.nameKey]).toBe("Sofia Bianchi");
    expect((await readCase(user.cookie, opened.id)).json().data[opened.nameKey]).toBe(
      "Sofia Bianchi",
    );
  });

  it("S2 409 🔴 — a submitted case refuses the edit AND keeps its values (AC1)", async () => {
    const user = await asUser(app);
    const opened = await draft(user.cookie);
    expect((await submitCase(user.cookie, opened.id)).statusCode).toBe(200);

    const res = await editCase(user.cookie, opened.id, { [opened.nameKey]: "Somebody Else" });

    expectError(res, 409);
    // The second half of the criterion. A 409 that had already written would
    // satisfy a status-code assertion and lose the submitted answers.
    const row = await prisma.case.findUniqueOrThrow({ where: { id: opened.id } });
    expect((row.data as Record<string, unknown>)[opened.nameKey]).toBe("Sofia Rossi");
  });

  it("S3 422 — a DIFFERENT input: an edit that empties a required answer", async () => {
    const user = await asUser(app);
    const opened = await draft(user.cookie);

    expect((await editCase(user.cookie, opened.id, {})).statusCode).toBe(422);
    const row = await prisma.case.findUniqueOrThrow({ where: { id: opened.id } });
    expect((row.data as Record<string, unknown>)[opened.nameKey]).toBe("Sofia Rossi");
  });

  it("S4 404 🔴 — a stranger's case id, and their answers untouched (AC3)", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const opened = await draft(owner.cookie);
    const before = await prisma.case.findUniqueOrThrow({ where: { id: opened.id } });

    expectError(await editCase(stranger.cookie, opened.id, { x: 1 }), 404);

    expect(await prisma.case.findUniqueOrThrow({ where: { id: opened.id } })).toEqual(before);
  });

  it("S5 400 — the body must carry `data`, and nothing else", async () => {
    const user = await asUser(app);
    const opened = await draft(user.cookie);
    expectValidationError(
      await app.inject({
        method: "PATCH",
        url: `/me/cases/${opened.id}`,
        headers: { cookie: user.cookie },
        payload: {},
      }),
      "data",
    );
    expectValidationError(
      await app.inject({
        method: "PATCH",
        url: `/me/cases/${opened.id}`,
        headers: { cookie: user.cookie },
        payload: { data: {}, status: "approved" },
      }),
    );
  });

  it("S6 401 — no credentials", async () => {
    const user = await asUser(app);
    const opened = await draft(user.cookie);
    expectError(await editCase(undefined, opened.id, {}), 401);
  });
});

describe("POST /me/cases/{id}/submit — submit a case", () => {
  it("S1 200 round-trip 🔴 — status, timestamp, event and notification (AC2)", async () => {
    const user = await asUser(app);
    const opened = await draft(user.cookie);

    const res = await submitCase(user.cookie, opened.id);

    expect(res.statusCode).toBe(200);
    // The next status comes from the type's `transitions`, not from a constant.
    expect(res.json().status).toBe("submitted");
    const row = await prisma.case.findUniqueOrThrow({ where: { id: opened.id } });
    expect(row.status).toBe("submitted");
    expect(row.submittedAt).not.toBeNull();
    const event = await prisma.caseEvent.findFirstOrThrow({
      where: { caseId: opened.id, type: "submitted" },
    });
    expect(event).toMatchObject({ fromStatus: "draft", toStatus: "submitted" });
    expect(notifyMock.notify.mock.calls.map((c) => c[0])).toContain("case.submitted");
  });

  it("S2 409 🔴 — a second submission is rejected and does NOT re-fire (AC2)", async () => {
    const user = await asUser(app);
    const opened = await draft(user.cookie);
    await submitCase(user.cookie, opened.id);
    const firstSubmittedAt = (await prisma.case.findUniqueOrThrow({ where: { id: opened.id } }))
      .submittedAt;
    notifyMock.notify.mockClear();

    expectError(await submitCase(user.cookie, opened.id), 409);

    // A one-way transition that re-notified would mail the customer and the ops
    // desk again for a case nothing happened to.
    expect(notifyMock.notify).not.toHaveBeenCalled();
    const row = await prisma.case.findUniqueOrThrow({ where: { id: opened.id } });
    expect(row.submittedAt).toEqual(firstSubmittedAt);
    expect(
      await prisma.caseEvent.count({ where: { caseId: opened.id, type: "submitted" } }),
      "and no second event",
    ).toBe(1);
  });

  it("S3 422 — a DIFFERENT input: an incomplete draft cannot be submitted", async () => {
    const user = await asUser(app);
    const nameKey = await intakeForm();
    const { type, entry } = await caseEntry();
    // Opened through the repository, so the create's own validation is bypassed
    // and the submit's re-validation is what is under test.
    const row = await prisma.case.create({
      data: {
        userId: user.id,
        contentTypeId: type.id,
        entryId: entry.id,
        status: "draft",
        data: {},
        trackingCode: `TRK-${unique()}`,
      },
    });
    void nameKey;

    expect((await submitCase(user.cookie, row.id)).statusCode).toBe(422);
    expect(
      (await prisma.case.findUniqueOrThrow({ where: { id: row.id } })).submittedAt,
      "a refused submission stamps nothing",
    ).toBeNull();
  });

  it("S4 404 🔴 — a stranger cannot submit somebody else's case (AC3)", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const opened = await draft(owner.cookie);

    expectError(await submitCase(stranger.cookie, opened.id), 404);

    expect(
      (await prisma.case.findUniqueOrThrow({ where: { id: opened.id } })).submittedAt,
    ).toBeNull();
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("S5 404 — an id nobody has", async () => {
    const user = await asUser(app);
    expectError(await submitCase(user.cookie, "not-a-real-id"), 404);
  });

  it("S6 401 — no credentials", async () => {
    const user = await asUser(app);
    const opened = await draft(user.cookie);
    expectError(await submitCase(undefined, opened.id), 401);
  });
});

describe("POST /cases/track — the public tracker", () => {
  it("S1 200 — the code and the owner's address together resolve a case", async () => {
    const user = await asUser(app);
    const opened = await draft(user.cookie);
    await submitCase(user.cookie, opened.id);

    const res = await track({ trackingCode: opened.trackingCode, email: user.email });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ trackingCode: opened.trackingCode, status: "submitted" });
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });

  it("S2 200 🔴 — nothing an operator wrote reaches an anonymous caller (AC4)", async () => {
    // 🔴 This was written when `caseTrackSchema` declared its timeline items as
    // `{ type: "object", additionalProperties: true }`, so Fastify stripped
    // NOTHING from them — and a `CaseEvent` carries `note`, `actorId`,
    // `fromStatus` and `metadata`. The explicit three-field map in `trackCase`
    // was the whole of the protection. #887 gave the item map its own schema,
    // so there are two nets now and this scenario proves the OUTER one: the
    // route, end to end, with a real operator's note in the row. The inner one
    // — that the schema still cuts even if the mapper stops — is
    // `test/unit/case-timeline-nets.test.ts`, which feeds the whole row
    // through the serialiser on every run rather than once.
    const user = await asUser(app);
    const officer = await asUser(app);
    const opened = await draft(user.cookie);
    await submitCase(user.cookie, opened.id);
    await prisma.caseEvent.create({
      data: {
        caseId: opened.id,
        type: "status_changed",
        fromStatus: "submitted",
        toStatus: "approved",
        note: "applicant-was-evasive-INTERNAL",
        actorId: officer.id,
        metadata: { riskScore: 91 },
      },
    });

    const raw = (await track({ trackingCode: opened.trackingCode, email: user.email })).body;

    for (const [what, secret] of [
      ["the officer's note", "applicant-was-evasive-INTERNAL"],
      ["the officer's id", officer.id],
      // NOT the score's own value. "91" is two characters, and the body carries four ISO
      // timestamps whose milliseconds collide with it roughly 8% of the time — `…:21.912Z`
      // contains "91". The key is what travels if the metadata blob is ever serialised, and
      // a field added to the body under any other name is caught by the exact key set below.
      ["the operator's risk metadata", "riskScore"],
      ["the case's internal id", opened.id],
      ["the owner's address", user.email],
      ["the applicant's own answers", "Sofia Rossi"],
    ] as const) {
      expect(raw, `${what} must not reach a public tracking page`).not.toContain(secret);
    }
    // And the exact shape, so a field added to the map is a decision.
    const body = JSON.parse(raw) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["status", "submittedAt", "timeline", "trackingCode"]);
    expect(Object.keys((body.timeline as Record<string, unknown>[])[0]!).sort()).toEqual([
      "at",
      "toStatus",
      "type",
    ]);
  });

  it("S3 404 🔴 — a wrong code and a wrong address are the same answer (AC4)", async () => {
    const user = await asUser(app);
    const opened = await draft(user.cookie);

    const wrongCode = await track({ trackingCode: "TRK-NOTHING", email: user.email });
    const wrongEmail = await track({
      trackingCode: opened.trackingCode,
      email: "somebody@else.test",
    });

    // Otherwise a tracking code alone tells a caller whether it is real, and an
    // address alone tells them whether that person has a case here.
    expectError(wrongCode, 404);
    expect(wrongEmail.statusCode).toBe(wrongCode.statusCode);
    expect(wrongEmail.body).toBe(wrongCode.body);
  });

  it("S4 404 🔴 — a type that does not enable guest tracking is invisible here", async () => {
    const user = await asUser(app);
    const opened = await draft(user.cookie, false);

    const res = await track({ trackingCode: opened.trackingCode, email: user.email });
    const unknown = await track({ trackingCode: "TRK-NOTHING", email: user.email });

    expectError(res, 404);
    expect(res.body, "and it is refused exactly as an unknown code is").toBe(unknown.body);
  });

  it("S7 200 round-trip 🔴 — a lookup writes nothing at all", async () => {
    // A POST that changes nothing. It is a POST because the two secrets must
    // not travel in a URL, not because it writes — and a tracker that appended
    // a "viewed" event, or stamped the case, would be a public endpoint
    // mutating a row on behalf of somebody who proved only that they hold two
    // strings. Asserted, because the method invites the opposite.
    const user = await asUser(app);
    const opened = await draft(user.cookie);
    const before = await prisma.case.findUniqueOrThrow({ where: { id: opened.id } });
    const eventsBefore = await prisma.caseEvent.count({ where: { caseId: opened.id } });

    expect((await track({ trackingCode: opened.trackingCode, email: user.email })).statusCode).toBe(
      200,
    );

    expect(await prisma.case.findUniqueOrThrow({ where: { id: opened.id } })).toEqual(before);
    expect(await prisma.caseEvent.count({ where: { caseId: opened.id } })).toBe(eventsBefore);
  });

  it("S5 400 — the body is closed and the address is shape-checked", async () => {
    expectValidationError(await track({ trackingCode: "TRK-1" }), "email");
    expectValidationError(await track({ email: "a@b.test" }), "trackingCode");
    expectValidationError(await track({ trackingCode: "TRK-1", email: "not-an-address" }), "email");
    expectValidationError(await track({ trackingCode: "TRK-1", email: "a@b.test", id: "x" }));
  });

  it("S6 200 — a DIFFERENT input: the address is matched case-insensitively", async () => {
    const user = await asUser(app);
    const opened = await draft(user.cookie);

    const res = await track({
      trackingCode: opened.trackingCode,
      email: user.email.toUpperCase(),
    });
    expect(res.statusCode).toBe(200);
  });
});
