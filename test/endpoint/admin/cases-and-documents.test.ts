import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * The staff side of cases: the queue, the detail, assignment, status
 * transitions, and document review with signed download (M30 T30.39, #608).
 *
 * The bundle's own framing is the right one — *staff see customer identity
 * documents, so capability scoping is the security boundary* — and two of the
 * four things AC 4 asks for are not there:
 *
 *   · #945 — the download token is bound to the document, the minting IP and
 *     120 seconds, and NOT to the admin who minted it; and the download it
 *     authorises is audited with `actorId: null`. So for the one action this
 *     surface exists to control, the system cannot say who did it.
 *   · #946 — FIXED in wave 4. `request.params.id` was read into all three
 *     document handlers and never used, so a document was reviewed, tokened and
 *     downloaded through any case's URL. `accessibleDocument` now takes the case
 *     and refuses with the same 404 an unknown document id gives.
 *
 * Neither is skipped. Both are asserted as they behave today with a comment
 * pointing at the issue, because the endpoints have to keep being tested and a
 * repair has to come past the assertion. What IS skipped is nothing: this
 * bundle's defects are all contract questions rather than faults with an
 * obvious correct answer to assert instead.
 *
 * Owned elsewhere and referenced rather than repeated:
 *   · test/integration/admin-cases.test.ts — the T22.6 walk, the bulk actions,
 *     the nav badges, and the "denies a non-cases:manage admin everywhere" sweep;
 *   · test/integration/case-documents.test.ts — the USER-side upload and token
 *     (single use, IP binding, a foreign user's 404) and the private-asset proxy
 *     refusal;
 *   · test/integration/case-e2e.test.ts — the full user → officer round trip.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const objects = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { createHash } = await import("node:crypto");
  const fake = {
    put: async ({ body, key }: { body: Buffer; key?: string }) => {
      const at = key ?? `media/${createHash("sha256").update(body).digest("hex")}`;
      objects.set(at, body);
      return at;
    },
    putStream: async ({ key }: { key: string }) => key,
    getObject: async (key: string) => {
      const bytes = objects.get(key);
      if (!bytes) {
        const error = new Error("NoSuchKey");
        error.name = "NoSuchKey";
        throw error;
      }
      const { Readable } = await import("node:stream");
      return {
        body: Readable.from(bytes),
        contentLength: bytes.length,
        contentType: "application/pdf",
      };
    },
    delete: async (key: string) => {
      objects.delete(key);
    },
    publicUrl: (key: string) => `https://bucket.test/${key}`,
    headObject: async (key: string) =>
      objects.has(key) ? { contentLength: objects.get(key)!.length } : null,
    createUploadGrant: () =>
      Promise.reject(new Error("createUploadGrant is not part of this path")),
  };
  return { ...actual, getMediaStorage: () => fake, storageForTarget: () => fake };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asOperatorIn } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { expectPersisted, expectRowCount } = await import("../../helpers/round-trip.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  objects.clear();
});

const unique = () => Math.random().toString(36).slice(2, 10);
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";
const GARBAGE = { cookie: "access_token=not-a-real-token" };

type Headers = Record<string, string | undefined>;
type Row = Record<string, unknown>;

const get = (headers: Headers, url: string) => app.inject({ method: "GET", url, headers });
const post = (headers: Headers, url: string, payload: Row = {}) =>
  app.inject({ method: "POST", url, headers, payload });
const patch = (headers: Headers, url: string, payload: Row = {}) =>
  app.inject({ method: "PATCH", url, headers, payload });

interface Actor {
  id: string;
  email: string;
  cookie: string;
  H: Headers;
}

/** A staff member holding a system role, by its key. */
async function officer(roleKey = "support"): Promise<Actor> {
  const email = `${roleKey}-${unique()}@x.test`;
  const user = await prisma.user.create({ data: { email, role: "ADMIN" } });
  await giveSystemRole(user.id, roleKey);
  const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
  return { id: user.id, email, cookie, H: { cookie } };
}

/** An admin whose capability set cannot reach cases at all. */
async function otherAdmin(): Promise<Headers> {
  const admin = await asAdminWithCapability(app, ["content:manage"]);
  return { cookie: admin.cookie };
}

async function customer(): Promise<Actor> {
  const email = `c-${unique()}@x.test`;
  const user = await prisma.user.create({ data: { email, role: "CUSTOMER" } });
  const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
  return { id: user.id, email, cookie, H: { cookie } };
}

/**
 * A case type with a deliberately STRICT flow, and one case of it.
 *
 * The flow is seeded rather than taken from whatever the instance has, because
 * AC 2 is about the type's configured list and a permissive fixture would let a
 * missing guard pass.
 */
async function aCase(ownerId: string) {
  const type = await prisma.contentType.create({
    data: {
      key: `prog-${unique()}`,
      name: "Programme",
      kind: "COLLECTION",
      config: {
        case: {
          enabled: true,
          statuses: ["draft", "submitted", "approved"],
          initialStatus: "draft",
          terminalStatuses: ["approved"],
          transitions: { draft: ["submitted"], submitted: ["approved"] },
          requiredDocTypes: [{ key: "identity", label: "ID", required: true }],
        },
      },
    },
  });
  const kase = await prisma.case.create({
    data: {
      userId: ownerId,
      contentTypeId: type.id,
      status: "draft",
      trackingCode: `CASE-${unique()}`,
      data: {},
    },
  });
  return { typeKey: type.key as string, id: kase.id };
}

const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("hello pdf")]);

/**
 * ONE call, deliberately. Building the headers from one `multipart()` and the
 * payload from another gives two different boundaries, and the result is a 500
 * rather than a 400 — which reads as a defect in the endpoint.
 */
function multipart(filename: string, contentType: string, buffer: Buffer) {
  const boundary = "----qc" + Math.random().toString(16).slice(2);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  return {
    payload: Buffer.concat([head, buffer, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

/** The customer uploads their own identity document; returns its id. */
async function aDocument(owner: Actor, caseId: string): Promise<string> {
  const file = multipart("passport.pdf", "application/pdf", PDF);
  const res = await app.inject({
    method: "POST",
    url: `/me/cases/${caseId}/documents?type=identity`,
    headers: { cookie: owner.cookie, ...file.headers },
    payload: file.payload,
  });
  expect(res.statusCode, `document upload failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json().id as string;
}

const docUrl = (caseId: string, docId: string) => `/admin/cases/${caseId}/documents/${docId}`;

/**
 * Toggle the `cases` feature through the admin surface, which busts its cache.
 * A case officer cannot do this — the toggle is its own capability — so the
 * fixture mints a super-admin rather than reusing the officer's cookie.
 */
async function setCasesFeature(enabled: boolean) {
  const root = await officer("super_admin");
  const res = await patch(root.H, "/admin/features/cases", { enabled });
  expect(res.statusCode, `feature toggle failed: ${res.body.slice(0, 200)}`).toBeLessThan(300);
}

const auditFor = (targetId: string) =>
  prisma.auditLog.findMany({
    where: { targetId },
    orderBy: { createdAt: "asc" },
    select: { action: true, actorId: true },
  });

/** Credential material must never appear; a customer's identity here is the payload. */
function expectNoCredentials(body: unknown, label: string) {
  const serialised = JSON.stringify(body);
  for (const needle of [
    "passwordHash",
    "twoFactorSecret",
    "recoveryCodes",
    "storageKey",
    "bucket.test",
  ]) {
    expect(serialised, `${label} leaked ${needle}`).not.toContain(needle);
  }
}

// ---------------------------------------------------------------------------

describe("GET /admin/cases/ — the staff queue", () => {
  it("S1/S2/S4/S5 lists both customers' cases and filters to one officer's own", async () => {
    const staff = await officer();
    const second = await officer();
    const custA = await customer();
    const custB = await customer();
    const caseA = await aCase(custA.id);
    const caseB = await aCase(custB.id);

    const all = await get(staff.H, "/admin/cases");
    expect(all.statusCode).toBe(200);
    expect(all.json().total).toBe(2);
    expect(
      all
        .json()
        .items.map((c: { id: string }) => c.id)
        .sort(),
    ).toEqual([caseA.id, caseB.id].sort());
    expect(all.json().items[0].ownerEmail).toBeTruthy();

    expect(
      (await post(staff.H, `/admin/cases/${caseA.id}/assign`, { assigneeId: second.id }))
        .statusCode,
    ).toBe(200);
    expect((await get(staff.H, `/admin/cases?assignedToId=${second.id}`)).json().total).toBe(1);
    expect((await get(staff.H, `/admin/cases?assignedToId=${staff.id}`)).json().total).toBe(0);

    // A filter that widened when its argument matched nothing would show an
    // officer the whole instance and look like a busy day.
    expect((await get(staff.H, `/admin/cases?assignedToId=${MISSING}`)).json().total).toBe(0);
  });

  it("S3/S4 filters by status and answers an empty instance with a 200", async () => {
    const staff = await officer();
    const empty = await get(staff.H, "/admin/cases");
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toMatchObject({ items: [], total: 0 });

    const cust = await customer();
    const kase = await aCase(cust.id);
    expect((await get(staff.H, "/admin/cases?status=draft")).json().total).toBe(1);
    expect((await get(staff.H, "/admin/cases?status=approved")).json().total).toBe(0);
    expect(kase.id).toBeTruthy();
  });

  it("S6/S7/S8/S9 🔒 carries identity by design and credentials never, and is gated and closed", async () => {
    const staff = await officer();
    const cust = await customer();
    await aCase(cust.id);

    const res = await get(staff.H, "/admin/cases");
    // The usual "no e-mail" assertion is deliberately NOT made here: a case
    // queue whose rows did not say whose case it is would be unusable, and
    // `ownerEmail` is in the response by design. The boundary is credentials.
    expect(JSON.stringify(res.json())).toContain(cust.email);
    expectNoCredentials(res.json(), "the case queue");

    expectError(await get({}, "/admin/cases"), 401);
    expectError(await get(GARBAGE, "/admin/cases"), 401);
    expectError(await get(await otherAdmin(), "/admin/cases"), 403);

    await setCasesFeature(false);
    try {
      // Ahead of auth: a guest gets 404, not 401.
      expectError(await get({}, "/admin/cases"), 404);
      expectError(await get(staff.H, "/admin/cases"), 404);
    } finally {
      await setCasesFeature(true);
    }
    expect((await get(staff.H, "/admin/cases")).statusCode).toBe(200);
  });
});

describe("GET /admin/cases/{id} — data, documents and the timeline", () => {
  it("🔴 #130: names the applicant's account", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);
    const detail = await get(staff.H, `/admin/cases/${kase.id}`);
    expect(detail.json().ownerUserId).toBe(cust.id);
  });

  it("S1/S2 returns the whole working view, and a review shows up in it", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);
    const docId = await aDocument(cust, kase.id);

    const detail = await get(staff.H, `/admin/cases/${kase.id}`);
    expect(detail.statusCode).toBe(200);
    expect(Object.keys(detail.json())).toEqual(
      expect.arrayContaining([
        "data",
        "documents",
        "statuses",
        // `ownerEmail`/`assigneeEmail` replaced the `owner`/`assignee` objects
        // this used to name, so the detail answers the two contact questions
        // the LIST already answered under those names (#545 via #922).
        // `assignee` is now the shared actor representation.
        "ownerEmail",
        "assigneeEmail",
        "assignee",
        "timeline",
      ]),
    );
    expect(detail.json().documents.map((d: { id: string }) => d.id)).toEqual([docId]);
    expect(detail.json().documents[0].status).toBe("pending");

    expect(
      (
        await patch(staff.H, `${docUrl(kase.id, docId)}/review`, {
          status: "approved",
          note: "Clear",
        })
      ).statusCode,
    ).toBe(200);
    const after = await get(staff.H, `/admin/cases/${kase.id}`);
    expect(after.json().documents[0]).toMatchObject({ status: "approved", reviewerNote: "Clear" });
  });

  it("S3 🔴 AC3 — re-assignment keeps the previous assignment in the timeline", async () => {
    const staff = await officer();
    const first = await officer();
    const second = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);

    expect(
      (await post(staff.H, `/admin/cases/${kase.id}/assign`, { assigneeId: first.id })).statusCode,
    ).toBe(200);
    expect(
      (await post(staff.H, `/admin/cases/${kase.id}/assign`, { assigneeId: second.id })).statusCode,
    ).toBe(200);

    // The column holds the CURRENT assignee — one column cannot hold a history…
    await expectPersisted("case", { id: kase.id }, { assignedToId: second.id });
    // …so the history is the timeline, and that is where AC3 is satisfied.
    const timeline = (await get(staff.H, `/admin/cases/${kase.id}`)).json().timeline as {
      type: string;
      actorId: string | null;
    }[];
    const assignments = timeline.filter((e) => e.type === "assigned");
    expect(assignments, "both assignments survive").toHaveLength(2);
    expect(assignments.every((e) => e.actorId === staff.id)).toBe(true);
  });

  it("S4/S5/S6/S7/S8 404s an unknown id, and is gated and closed", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);

    expectError(await get(staff.H, `/admin/cases/${MISSING}`), 404);
    expectNoCredentials((await get(staff.H, `/admin/cases/${kase.id}`)).json(), "the case detail");

    expectError(await get({}, `/admin/cases/${kase.id}`), 401);
    expectError(await get(GARBAGE, `/admin/cases/${kase.id}`), 401);
    expectError(await get(await otherAdmin(), `/admin/cases/${kase.id}`), 403);
  });
});

describe("GET /admin/cases/ and /{id} — the form the answers are filled on", () => {
  /** The type of a case, made to name this form. */
  async function nameForm(typeKey: string, formSlug: string) {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: typeKey } });
    const config = type.config as { case: Row };
    await prisma.contentType.update({
      where: { id: type.id },
      data: { config: { ...config, case: { ...config.case, formSlug } } as never },
    });
  }
  const formOf = async (H: Headers, id: string) => {
    const list = (await get(H, "/admin/cases/")).json().items as { id: string; form: unknown }[];
    const detail = (await get(H, `/admin/cases/${id}`)).json();
    return { list: list.find((one) => one.id === id)!.form, detail: detail.form };
  };

  it("names it by id, slug and title in both, and null for a type with none", async () => {
    const staff = await officer();
    const owner = await customer();
    const withForm = await aCase(owner.id);
    const without = await aCase(owner.id);
    const form = await prisma.form.create({
      data: { slug: `apply-${unique()}`, title: "Application", status: "DRAFT" },
    });
    await nameForm(withForm.typeKey, form.slug);

    const named = { id: form.id, slug: form.slug, title: "Application" };
    expect(await formOf(staff.H, withForm.id)).toEqual({ list: named, detail: named });
    expect(await formOf(staff.H, without.id)).toEqual({ list: null, detail: null });
  });

  it("🔒 does not name another organisation's form", async () => {
    const owner = await customer();
    const kase = await aCase(owner.id);
    const shop = await prisma.organization.create({
      data: { key: `shop-${unique()}`, name: "Shop" },
    });
    const form = await prisma.form.create({
      data: { slug: `theirs-${unique()}`, title: "Theirs", organizationId: shop.id },
    });
    await nameForm(kase.typeKey, form.slug);

    const staff = await officer();
    expect(await formOf(staff.H, kase.id)).toEqual({ list: null, detail: null });
  });
});

describe("PATCH /admin/cases/{id}/status — the type's own flow", () => {
  it("S1/S2 🔴 AC2 — a declared transition writes the row, the timeline entry and the notification", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);

    const res = await patch(staff.H, `/admin/cases/${kase.id}/status`, {
      status: "submitted",
      note: "Papers received",
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    await expectPersisted("case", { id: kase.id }, { status: "submitted" });

    const timeline = (await get(staff.H, `/admin/cases/${kase.id}`)).json().timeline as Row[];
    expect(timeline[0]).toMatchObject({
      type: "status_changed",
      fromStatus: "draft",
      toStatus: "submitted",
      note: "Papers received",
      actorId: staff.id,
    });
    // A transition that persisted and told nobody is the failure an operator
    // hears about from the customer.
    expect(mockNotify.notify).toHaveBeenCalled();
    // 🔴 F-561: the officer's note is a variable of the event and goes to the person.
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "case.status_changed",
      expect.objectContaining({ note: "Papers received" }),
      expect.anything(),
    );
    const { getEventDefinition } =
      await import("../../../src/services/notifications/events/registry.js");
    const event = getEventDefinition("case.status_changed")!;
    expect(event.variables).toContain("note");
    expect(event.defaults.body).toContain("{{note}}");
  });

  it("S3/S4 🔴 AC2 — an unconfigured status is a 400 and an unreachable one is a 409", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);

    // Two refusals, two codes, and the difference is what a client acts on: one
    // is a bug in the caller, the other is a workflow state a user can be told.
    const unknown = await patch(staff.H, `/admin/cases/${kase.id}/status`, { status: "banana" });
    expectError(unknown, 400, "BAD_REQUEST");
    expect(unknown.json().error.message).toContain("banana");

    const unreachable = await patch(staff.H, `/admin/cases/${kase.id}/status`, {
      status: "approved",
    });
    expectError(unreachable, 409, "CONFLICT");
    expect(unreachable.json().error.message).toContain("draft");

    await expectPersisted("case", { id: kase.id }, { status: "draft" });
    expect(mockNotify.notify).not.toHaveBeenCalled();

    // …and a THIRD refusal, with its own meaning: once the case is in that
    // status, asking for it again is a no-op request rather than an illegal
    // move, and it answers 400 "already in that status" rather than 409.
    expect(
      (await patch(staff.H, `/admin/cases/${kase.id}/status`, { status: "submitted" })).statusCode,
    ).toBe(200);
    const repeat = await patch(staff.H, `/admin/cases/${kase.id}/status`, { status: "submitted" });
    expectError(repeat, 400, "BAD_REQUEST");
    expect(repeat.json().error.message).toContain("already");
    await expectPersisted("case", { id: kase.id }, { status: "submitted" });
  });

  it("S5/S6/S7/S8/S9 validates, 404s, is gated and closed", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);

    expectValidationError(await patch(staff.H, `/admin/cases/${kase.id}/status`, {}), "status");
    expectValidationError(
      await patch(staff.H, `/admin/cases/${kase.id}/status`, { status: "submitted", nope: 1 }),
      "nope",
    );
    expectError(
      await patch(staff.H, `/admin/cases/${MISSING}/status`, { status: "submitted" }),
      404,
    );

    expectError(await patch({}, `/admin/cases/${kase.id}/status`, { status: "submitted" }), 401);
    expectError(
      await patch(GARBAGE, `/admin/cases/${kase.id}/status`, { status: "submitted" }),
      401,
    );
    expectError(
      await patch(await otherAdmin(), `/admin/cases/${kase.id}/status`, { status: "submitted" }),
      403,
    );
    await expectPersisted("case", { id: kase.id }, { status: "draft" });
    expect(mockNotify.notify).not.toHaveBeenCalled();
  });
});

describe("POST /admin/cases/{id}/assign — who is working this", () => {
  it("S1/S2/S3 🔴 AC3 — assigns, unassigns, and keeps every assignment in the timeline", async () => {
    const staff = await officer();
    const first = await officer();
    const second = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);

    expect(
      (await post(staff.H, `/admin/cases/${kase.id}/assign`, { assigneeId: first.id })).statusCode,
    ).toBe(200);
    await expectPersisted("case", { id: kase.id }, { assignedToId: first.id });
    expect((await get(staff.H, `/admin/cases?assignedToId=${first.id}`)).json().total).toBe(1);

    expect(
      (await post(staff.H, `/admin/cases/${kase.id}/assign`, { assigneeId: second.id })).statusCode,
    ).toBe(200);
    await expectPersisted("case", { id: kase.id }, { assignedToId: second.id });
    expect((await get(staff.H, `/admin/cases?assignedToId=${first.id}`)).json().total).toBe(0);

    expect(
      (await post(staff.H, `/admin/cases/${kase.id}/assign`, { assigneeId: null })).statusCode,
    ).toBe(200);
    await expectPersisted("case", { id: kase.id }, { assignedToId: null });
    expect((await get(staff.H, `/admin/cases?assignedToId=${second.id}`)).json().total).toBe(0);

    const timeline = (await get(staff.H, `/admin/cases/${kase.id}`)).json().timeline as {
      type: string;
    }[];
    expect(timeline.filter((e) => e.type === "assigned").length).toBeGreaterThanOrEqual(2);
  });

  it("🔴 #349 — the picker names whoever the assignment accepts, and nobody it refuses", async () => {
    const staff = await officer();
    const other = await officer();
    const gone = await officer();
    const outsider = await asAdminWithCapability(app, ["content:manage"]);
    const kase = await aCase((await customer()).id);
    await prisma.user.update({ where: { id: gone.id }, data: { status: "DISABLED" } });
    await prisma.user.update({ where: { id: other.id }, data: { firstName: "Ana" } });
    await prisma.user.update({ where: { id: staff.id }, data: { firstName: "Zoe" } });

    const url = `/admin/cases/${kase.id}/assignees`;
    const res = await get(staff.H, url);
    expect(res.statusCode, res.body).toBe(200);
    const listed = (res.json().assignees as { id: string }[]).map((person) => person.id);
    expect(listed).toEqual([other.id, staff.id]);
    expect((await get(staff.H, `${url}?pageSize=1&page=2`)).json()).toMatchObject({
      total: 2,
      assignees: [{ id: staff.id }],
    });

    for (const id of [staff.id, other.id, gone.id, outsider.user.id]) {
      const assigned = await post(staff.H, `/admin/cases/${kase.id}/assign`, { assigneeId: id });
      expect(assigned.statusCode, id).toBe(listed.includes(id) ? 200 : 400);
    }

    expectError(await get(staff.H, `/admin/cases/${MISSING}/assignees`), 404);
    expectError(await get(await otherAdmin(), url), 403);
    // Reading cases is not handing them out.
    const reader = await asAdminWithCapability(app, ["cases:author"]);
    expectError(await get({ cookie: reader.cookie }, url), 403);
  });

  it("S4/S5/S6/S8/S9 refuses an assignee who cannot work cases, and is closed", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);

    // Assigning work to an account that cannot open it stays invisible until a
    // deadline, so it is refused at the write.
    expectError(
      await post(staff.H, `/admin/cases/${kase.id}/assign`, { assigneeId: cust.id }),
      400,
    );
    expectError(
      await post(staff.H, `/admin/cases/${kase.id}/assign`, { assigneeId: MISSING }),
      400,
    );
    await expectPersisted("case", { id: kase.id }, { assignedToId: null });

    expectValidationError(await post(staff.H, `/admin/cases/${kase.id}/assign`, {}), "assigneeId");
    expectError(
      await post(staff.H, `/admin/cases/${MISSING}/assign`, { assigneeId: staff.id }),
      404,
    );

    expectError(await post({}, `/admin/cases/${kase.id}/assign`, { assigneeId: staff.id }), 401);
    expectError(
      await post(GARBAGE, `/admin/cases/${kase.id}/assign`, { assigneeId: staff.id }),
      401,
    );
    expectError(
      await post(await otherAdmin(), `/admin/cases/${kase.id}/assign`, { assigneeId: staff.id }),
      403,
    );
    await expectPersisted("case", { id: kase.id }, { assignedToId: null });
  });
});

describe("POST /admin/cases/{id}/documents/{docId}/download-token — minting the right to look", () => {
  it("S1/S2 mints a hashed, short-lived grant and audits the officer who asked", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);
    const docId = await aDocument(cust, kase.id);

    const res = await post(staff.H, `${docUrl(kase.id, docId)}/download-token`);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    expect(res.json().token).toEqual(expect.any(String));
    expect(res.json().expiresInSeconds).toBeGreaterThan(0);
    expect(res.headers["cache-control"]).toContain("no-store");

    // The grant stores the HASH, never the token — a database read must not
    // hand somebody the credential.
    const grant = await prisma.caseDownloadToken.findFirstOrThrow({ where: { documentId: docId } });
    expect(grant.tokenHash).not.toBe(res.json().token);
    expect(grant.tokenHash).toHaveLength(64);
    expect(grant.usedAt).toBeNull();
    expect(grant.expiresAt.getTime()).toBeGreaterThan(Date.now());

    expect(await auditFor(docId)).toEqual(
      expect.arrayContaining([{ action: "case_document.token_minted", actorId: staff.id }]),
    );
  });

  it("S3 404 — the grant records its minter, and another admin cannot spend it (#945)", async () => {
    // AC 4 asks for a token "bound to the admin and the document". It was bound
    // to the document, the minting IP and 120 seconds — and in an office behind
    // one NAT gateway, "the same IP" is everybody.
    const minter = await officer();
    const other = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);
    const docId = await aDocument(cust, kase.id);

    const grant = await post(minter.H, `${docUrl(kase.id, docId)}/download-token`);
    const row = await prisma.caseDownloadToken.findFirstOrThrow({ where: { documentId: docId } });
    expect(row.mintedById, "the grant records who minted it").toBe(minter.id);

    // 🔴 `other` holds `cases:manage` and could mint their own token for this
    // document. The check is not about what they may see — it is that a token
    // found in an access log, a proxy log or a browser history is useless to
    // anybody but the person it was issued to.
    const byOther = await get(
      other.H,
      `${docUrl(kase.id, docId)}/download?token=${grant.json().token}`,
    );
    expectError(byOther, 404);

    // The refusal did not spend it — the minter can still use their own token.
    const byMinter = await get(
      minter.H,
      `${docUrl(kase.id, docId)}/download?token=${grant.json().token}`,
    );
    expect(byMinter.statusCode, byMinter.body.slice(0, 160)).toBe(200);
    expect(byMinter.headers["content-disposition"]).toContain("attachment");
  });

  it("🔴 F-563 — whoever may decide on a document may open it: a `cases:author` mints and downloads", async () => {
    const author = await asAdminWithCapability(app, ["cases:author"], {
      emailVerifiedAt: new Date(),
    });
    const H = { cookie: author.cookie! };
    const cust = await customer();
    const kase = await aCase(cust.id);
    const docId = await aDocument(cust, kase.id);

    // Deciding was already theirs; opening is the same capability now.
    const grant = await post(H, `${docUrl(kase.id, docId)}/download-token`);
    expect(grant.statusCode, grant.body.slice(0, 160)).toBe(201);
    const bytes = await get(H, `${docUrl(kase.id, docId)}/download?token=${grant.json().token}`);
    expect(bytes.statusCode).toBe(200);
    const decided = await patch(H, `${docUrl(kase.id, docId)}/review`, { status: "approved" });
    expect(decided.statusCode, decided.body.slice(0, 160)).toBe(200);
    // The supervisor's half is still not theirs.
    expectError(await patch(H, `/admin/cases/${kase.id}/status`, { status: "submitted" }), 403);
  });

  it("🔴 a document whose opening cannot be recorded is not sent to an operator; a new token opens it", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);
    const docId = await aDocument(cust, kase.id);
    const open = async () => {
      const grant = await post(staff.H, `${docUrl(kase.id, docId)}/download-token`);
      return `${docUrl(kase.id, docId)}/download?token=${grant.json().token}`;
    };
    const url = await open();
    const lost = vi
      .spyOn(prisma.auditLog, "create")
      .mockRejectedValueOnce(new Error("the row is lost"));
    const res = await get(staff.H, url);
    lost.mockRestore();
    expect(expectError(res, 503).key).toBe("case.document_not_recorded");
    expect(res.headers["content-disposition"]).toBeUndefined();
    expect((await get(staff.H, await open())).statusCode).toBe(200);
  });

  it("🔴 F-562 — an infected document is refused BEFORE the token is spent and no download row is written", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);
    const docId = await aDocument(cust, kase.id);
    const grant = await post(staff.H, `${docUrl(kase.id, docId)}/download-token`);
    const doc = await prisma.caseDocument.findUniqueOrThrow({ where: { id: docId } });
    await prisma.asset.update({
      where: { id: doc.assetId },
      data: { scanStatus: "INFECTED" },
    });

    const res = await get(
      staff.H,
      `${docUrl(kase.id, docId)}/download?token=${grant.json().token}`,
    );

    expectError(res, 404);
    // Nothing was spent and nothing was claimed.
    const row = await prisma.caseDownloadToken.findFirstOrThrow({ where: { documentId: docId } });
    expect(row.usedAt).toBeNull();
    expect(
      await prisma.auditLog.count({
        where: { action: "case_document.downloaded", targetId: docId },
      }),
    ).toBe(0);
  });

  it("S4/S5 404 — a document of another case, and an unknown document (#946)", async () => {
    // INVERTED. It asserted the 201 and then spent the token to show the mint
    // was not a harmless echo: a document was tokened and downloaded through ANY
    // case's URL, because `request.params.id` was read into the handler's type
    // and never used.
    //
    // The two refusals are the SAME refusal on purpose — a caller must not be
    // able to tell "that document is in another case" from "there is no such
    // document", which is what AC 4 means by the same envelope.
    const staff = await officer();
    const custA = await customer();
    const custB = await customer();
    const caseA = await aCase(custA.id);
    const caseB = await aCase(custB.id);
    const docOfA = await aDocument(custA, caseA.id);

    const wrongCase = await post(staff.H, `${docUrl(caseB.id, docOfA)}/download-token`);
    expectError(wrongCase, 404);
    const unknown = await post(staff.H, `${docUrl(caseA.id, MISSING)}/download-token`);
    expectError(unknown, 404);
    expect(wrongCase.body).toBe(unknown.body);

    // The control: through its OWN case the same document still mints and
    // downloads, so the refusal is about the case in the path and not about the
    // surface being closed.
    const right = await post(staff.H, `${docUrl(caseA.id, docOfA)}/download-token`);
    expect(right.statusCode).toBe(201);
    expect(
      (await get(staff.H, `${docUrl(caseA.id, docOfA)}/download?token=${right.json().token}`))
        .statusCode,
    ).toBe(200);
  });

  it("S5b 404 — a token minted correctly cannot be SPENT through the wrong case", async () => {
    // The mint and the download are two requests, and only the first was fixed
    // by the check above. The path names a case at the moment the bytes leave
    // too, and a URL that lies there is the one a reviewer reads afterwards.
    const staff = await officer();
    const custA = await customer();
    const custB = await customer();
    const caseA = await aCase(custA.id);
    const caseB = await aCase(custB.id);
    const docOfA = await aDocument(custA, caseA.id);

    const grant = await post(staff.H, `${docUrl(caseA.id, docOfA)}/download-token`);
    expect(grant.statusCode).toBe(201);

    expectError(
      await get(staff.H, `${docUrl(caseB.id, docOfA)}/download?token=${grant.json().token}`),
      404,
    );

    // 🔴 And the token SURVIVED it. A single-use token burnt by a mistyped case
    // id would cost an operator a second round trip for a mistake the server saw
    // coming, so the case is checked before the token is spent.
    expect(
      (await get(staff.H, `${docUrl(caseA.id, docOfA)}/download?token=${grant.json().token}`))
        .statusCode,
    ).toBe(200);
  });

  it("S6/S7/S8/S9 🔒 leaks nothing, and is gated and closed", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);
    const docId = await aDocument(cust, kase.id);
    const url = `${docUrl(kase.id, docId)}/download-token`;

    expectNoCredentials((await post(staff.H, url)).json(), "the mint response");
    expect(JSON.stringify((await post(staff.H, url)).json())).not.toContain(cust.email);

    expectError(await post({}, url), 401);
    expectError(await post(GARBAGE, url), 401);
    expectError(await post(await otherAdmin(), url), 403);
    const mintedByAnyone = await prisma.caseDownloadToken.count({ where: { documentId: docId } });
    expect(mintedByAnyone, "a refused mint creates no grant").toBe(2);

    await setCasesFeature(false);
    try {
      expectError(await post({}, url), 404);
      expectError(await post(staff.H, url), 404);
    } finally {
      await setCasesFeature(true);
    }
  });
});

describe("GET /admin/cases/{id}/documents/{docId}/download — redeeming it", () => {
  async function aGrant(staff: Actor, caseId: string, docId: string): Promise<string> {
    const res = await post(staff.H, `${docUrl(caseId, docId)}/download-token`);
    expect(res.statusCode).toBe(201);
    return res.json().token as string;
  }

  it("S1/S2/S3 🔒 streams once, hardened, and is spent afterwards", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);
    const docId = await aDocument(cust, kase.id);
    const token = await aGrant(staff, kase.id, docId);

    const res = await get(staff.H, `${docUrl(kase.id, docId)}/download?token=${token}`);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    // Four headers, four different ways a customer's identity document goes
    // wrong, and none of them is visible in a 200.
    expect(res.headers["content-disposition"]).toBe('attachment; filename="passport.pdf"');
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toContain("sandbox");
    expect(res.headers["cache-control"]).toContain("no-store");

    const grant = await prisma.caseDownloadToken.findFirstOrThrow({ where: { documentId: docId } });
    expect(grant.usedAt).not.toBeNull();
    expect(grant.usedIp).toBeTruthy();

    // Spent, not forbidden: it existed and was used, which is a different fact
    // from "you never had this".
    expectError(await get(staff.H, `${docUrl(kase.id, docId)}/download?token=${token}`), 410);
  });

  it("S4 refuses a missing, unknown and expired token, each with its own code", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);
    const docId = await aDocument(cust, kase.id);

    expectError(await get(staff.H, `${docUrl(kase.id, docId)}/download`), 400);
    expectError(
      await get(staff.H, `${docUrl(kase.id, docId)}/download?token=not-a-real-grant`),
      403,
    );

    const token = await aGrant(staff, kase.id, docId);
    // Expiry, moved rather than waited for — 120 seconds is not a test budget.
    await prisma.caseDownloadToken.updateMany({
      where: { documentId: docId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expectError(await get(staff.H, `${docUrl(kase.id, docId)}/download?token=${token}`), 403);
    const grant = await prisma.caseDownloadToken.findFirstOrThrow({ where: { documentId: docId } });
    expect(grant.usedAt, "an expired token is not consumed on the way out").toBeNull();
  });

  it("S5 the download of an identity document names who opened it (#945)", async () => {
    // For the one action this surface exists to control — a member of staff
    // opening a customer's identity document — the system could not say who did
    // it. The mint was attributed and the download was not, which is why the
    // mint reads like a proxy for it and is not one: an officer may mint twice
    // and a third person may spend either.
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);
    const docId = await aDocument(cust, kase.id);
    const token = await aGrant(staff, kase.id, docId);

    expect(
      (await get(staff.H, `${docUrl(kase.id, docId)}/download?token=${token}`)).statusCode,
    ).toBe(200);

    const rows = await auditFor(docId);
    const download = rows.find((r) => r.action === "case_document.downloaded");
    expect(download?.actorId, "the download names the officer who took the bytes").toBe(staff.id);
    expect(rows.find((r) => r.action === "case_document.token_minted")?.actorId).toBe(staff.id);

    // And the grant itself records both ends, so the two agree even if the
    // audit row is rotated away.
    const grant = await prisma.caseDownloadToken.findFirstOrThrow({
      where: { documentId: docId },
      orderBy: { createdAt: "desc" },
    });
    expect(grant.mintedById).toBe(staff.id);
    expect(grant.usedById).toBe(staff.id);
  });

  it("S8/S9/S10 is gated and closed, before the download token is looked at", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);
    const docId = await aDocument(cust, kase.id);
    const token = await aGrant(staff, kase.id, docId);
    const url = `${docUrl(kase.id, docId)}/download?token=${token}`;

    expectError(await get({}, url), 401);
    expectError(await get(GARBAGE, url), 401);
    expectError(await get(await otherAdmin(), url), 403);
    // The refusals happened at the route, so the grant is still unspent.
    const grant = await prisma.caseDownloadToken.findFirstOrThrow({ where: { documentId: docId } });
    expect(grant.usedAt).toBeNull();
    await expectRowCount("auditLog", { targetId: docId, action: "case_document.downloaded" }, 0);
  });
});

describe("PATCH /admin/cases/{id}/documents/{docId}/review — approve or reject", () => {
  it("S1/S2 🔴 writes the verdict, the timeline entry and the notification, both ways", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);
    const docId = await aDocument(cust, kase.id);

    const approved = await patch(staff.H, `${docUrl(kase.id, docId)}/review`, {
      status: "approved",
      note: "Clear",
    });
    expect(approved.statusCode, approved.body.slice(0, 200)).toBe(200);
    await expectPersisted(
      "caseDocument",
      { id: docId },
      { status: "approved", reviewerNote: "Clear" },
    );
    expect(mockNotify.notify).toHaveBeenCalled();

    vi.clearAllMocks();
    const rejected = await patch(staff.H, `${docUrl(kase.id, docId)}/review`, {
      status: "rejected",
      note: "Expired",
    });
    expect(rejected.statusCode).toBe(200);
    await expectPersisted(
      "caseDocument",
      { id: docId },
      { status: "rejected", reviewerNote: "Expired" },
    );
    // A rejection the customer never hears about stalls the case with neither
    // side knowing why, so the notification is asserted for BOTH verdicts.
    expect(mockNotify.notify).toHaveBeenCalled();

    const timeline = (await get(staff.H, `/admin/cases/${kase.id}`)).json().timeline as {
      type: string;
    }[];
    expect(timeline.filter((e) => e.type === "document_reviewed")).toHaveLength(2);

    // 🔴 F-040: both decisions are in the audit log, with their reasons.
    const audited = await prisma.auditLog.findMany({
      where: { action: "case_document.reviewed", targetId: docId },
      orderBy: { createdAt: "asc" },
    });
    expect(audited.map((row) => row.metadata)).toEqual([
      { caseId: kase.id, status: "approved", reason: "Clear" },
      { caseId: kase.id, status: "rejected", reason: "Expired" },
    ]);
  });

  it("S3/S5 refuses a third verdict, a missing one and an unknown document", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);
    const docId = await aDocument(cust, kase.id);

    expectError(
      await patch(staff.H, `${docUrl(kase.id, docId)}/review`, { status: "pending" }),
      400,
    );
    expectValidationError(await patch(staff.H, `${docUrl(kase.id, docId)}/review`, {}), "status");
    expectValidationError(
      await patch(staff.H, `${docUrl(kase.id, docId)}/review`, { status: "approved", nope: 1 }),
      "nope",
    );
    await expectPersisted("caseDocument", { id: docId }, { status: "pending" });
    expectError(
      await patch(staff.H, `${docUrl(kase.id, MISSING)}/review`, { status: "approved" }),
      404,
    );
  });

  it("S4 404 — a document of another case is not reviewed through this case's URL (#946)", async () => {
    // INVERTED. It asserted the 200 and the note landing on the document's REAL
    // case, so an officer who mistyped a case id changed a case they never
    // opened and saw success.
    //
    // Not an escalation — an admin with `cases.edit` may already review every
    // document by its correct URL — but the path asserted a case nothing
    // checked, and it becomes a security bug the day per-case scoping arrives:
    // assignment already exists, the rule would be written on `params.id`, and
    // these handlers ignored it.
    const staff = await officer();
    const custA = await customer();
    const custB = await customer();
    const caseA = await aCase(custA.id);
    const caseB = await aCase(custB.id);
    const docOfA = await aDocument(custA, caseA.id);

    expectError(
      await patch(staff.H, `${docUrl(caseB.id, docOfA)}/review`, {
        status: "approved",
        note: "via the wrong case",
      }),
      404,
    );

    // The row, not the response: a refusal that still wrote would have moved the
    // document and put an event on a case nobody opened.
    await expectPersisted("caseDocument", { id: docOfA }, { status: "pending" });
    const onA = (await get(staff.H, `/admin/cases/${caseA.id}`)).json().timeline as {
      type: string;
    }[];
    expect(onA.filter((e) => e.type === "document_reviewed")).toHaveLength(0);

    // The control: the same review through the RIGHT case still works.
    expect(
      (
        await patch(staff.H, `${docUrl(caseA.id, docOfA)}/review`, {
          status: "approved",
          note: "via the right case",
        })
      ).statusCode,
    ).toBe(200);
  });

  it("S6/S7/S8/S9 🔒 leaks nothing, and is gated and closed", async () => {
    const staff = await officer();
    const cust = await customer();
    const kase = await aCase(cust.id);
    const docId = await aDocument(cust, kase.id);
    const url = `${docUrl(kase.id, docId)}/review`;

    expectError(await patch({}, url, { status: "approved" }), 401);
    expectError(await patch(GARBAGE, url, { status: "approved" }), 401);
    expectError(await patch(await otherAdmin(), url, { status: "approved" }), 403);
    await expectPersisted("caseDocument", { id: docId }, { status: "pending" });
    expect(mockNotify.notify).not.toHaveBeenCalled();

    const ok = await patch(staff.H, url, { status: "approved" });
    expectNoCredentials(ok.json(), "the review response");
    expect(JSON.stringify(ok.json())).not.toContain(cust.email);
  });
});

// --- another organisation's case (#1114) ------------------------------------
//
// #1062 moved the three CASE routes onto `findCaseInOrganization`. The document
// routes went through `accessibleDocument`, whose admin branch was "may access
// any case's documents" — and an operator in A minted a token for, downloaded
// and rejected B's customer's passport while `GET /admin/cases/{id}` answered
// them 404. Each scenario asserts the refusal, that nothing of B's moved, and
// A's own document as the control.

const { createHash } = await import("node:crypto");

async function documentsInTwoOrganizations() {
  const tag = unique();
  const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
  const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
  const owner = await customer();
  const ours = await aCase(owner.id);
  const theirs = await aCase(owner.id);
  await prisma.case.update({ where: { id: ours.id }, data: { organizationId: a.id } });
  await prisma.case.update({ where: { id: theirs.id }, data: { organizationId: b.id } });
  const operator = await asOperatorIn(app, a, ["cases:manage"]);
  return {
    H: operator.headers,
    operatorId: operator.id,
    ours: { caseId: ours.id, docId: await aDocument(owner, ours.id) },
    theirs: { caseId: theirs.id, docId: await aDocument(owner, theirs.id) },
  };
}

const docRow = (id: string) =>
  prisma.caseDocument.findUniqueOrThrow({
    where: { id },
    select: { status: true, reviewedById: true, reviewerNote: true },
  });

describe("POST /admin/cases/{id}/documents/{docId}/download-token — another organisation's case (#1114)", () => {
  it("🔴 404s B's document and mints nothing", async () => {
    const { H, ours, theirs } = await documentsInTwoOrganizations();
    expectError(await post(H, `${docUrl(theirs.caseId, theirs.docId)}/download-token`), 404);
    expect(await prisma.caseDownloadToken.count({ where: { documentId: theirs.docId } })).toBe(0);
    expect((await post(H, `${docUrl(ours.caseId, ours.docId)}/download-token`)).statusCode).toBe(
      201,
    );
  });
});

describe("GET /admin/cases/{id}/documents/{docId}/download — another organisation's case (#1114)", () => {
  it("🔴 a token for B's document, held by this operator, is refused at redemption and not spent", async () => {
    // Planted rather than minted, because the mint now refuses: this is the
    // redemption's OWN check, which is what stands in front of a token minted
    // before the operator lost the organisation — or before this fix.
    const { H, operatorId, ours, theirs } = await documentsInTwoOrganizations();
    const raw = `planted-${unique()}`;
    const planted = await prisma.caseDownloadToken.create({
      data: {
        documentId: theirs.docId,
        tokenHash: createHash("sha256").update(raw).digest("hex"),
        mintedById: operatorId,
        requestIp: "127.0.0.1",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    expectError(await get(H, `${docUrl(theirs.caseId, theirs.docId)}/download?token=${raw}`), 404);
    expect(
      (await prisma.caseDownloadToken.findUniqueOrThrow({ where: { id: planted.id } })).usedAt,
    ).toBeNull();

    const minted = await post(H, `${docUrl(ours.caseId, ours.docId)}/download-token`);
    const mine = await get(
      H,
      `${docUrl(ours.caseId, ours.docId)}/download?token=${minted.json().token}`,
    );
    expect(mine.statusCode).toBe(200);
  });
});

describe("PATCH /admin/cases/{id}/documents/{docId}/review — another organisation's case (#1114)", () => {
  it("🔴 404s B's document and leaves its review exactly as it was", async () => {
    const { H, ours, theirs } = await documentsInTwoOrganizations();
    const before = await docRow(theirs.docId);
    const verdict = { status: "rejected", note: "blurred" };

    expectError(await patch(H, `${docUrl(theirs.caseId, theirs.docId)}/review`, verdict), 404);
    expect(await docRow(theirs.docId)).toEqual(before);

    expect((await patch(H, `${docUrl(ours.caseId, ours.docId)}/review`, verdict)).statusCode).toBe(
      200,
    );
    expect((await docRow(ours.docId)).status).toBe("rejected");
  });
});

describe("POST /admin/bulk/case_documents — another organisation's case (#1114)", () => {
  it("🔴 a selection naming B's document fails that record and reviews A's", async () => {
    // A bulk selection is ids the caller supplies: nothing upstream narrowed
    // them. The single-document route's defect with a loop on the end.
    const { H, ours, theirs } = await documentsInTwoOrganizations();
    const before = await docRow(theirs.docId);
    const res = await app.inject({
      method: "POST",
      url: "/admin/bulk/case_documents",
      headers: H,
      payload: { action: "reject", ids: [theirs.docId, ours.docId] },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const results = new Map(
      (res.json().results as { id: string; ok: boolean }[]).map((r) => [r.id, r.ok]),
    );
    expect([results.get(theirs.docId), results.get(ours.docId)]).toEqual([false, true]);
    expect(await docRow(theirs.docId)).toEqual(before);
    expect((await docRow(ours.docId)).status).toBe("rejected");
  });
});

describe("POST /admin/cases/{id}/assign — somebody who can work a case of that organisation (#222)", () => {
  it("🔴 takes the organisation's own operator or the instance's, and not somebody of elsewhere", async () => {
    const { H, ours } = await documentsInTwoOrganizations();
    const { organizationId } = await prisma.case.findUniqueOrThrow({ where: { id: ours.caseId } });
    const shop = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId } });
    const assign = async (assigneeId: string) =>
      (await post(H, `/admin/cases/${ours.caseId}/assign`, { assigneeId })).statusCode;

    const colleague = await asOperatorIn(app, shop, ["cases:manage"]);
    expect.soft(await assign(colleague.id), "theirs, with nothing at the root").toBe(200);
    const everywhere = await asAdminWithCapability(app, ["cases:manage@all_orgs"]);
    expect.soft(await assign(everywhere.id), "the instance's, for every organisation").toBe(200);
    const atRoot = await asAdminWithCapability(app, ["cases:manage"]);
    expect.soft(await assign(atRoot.id), "the root's own cases only").toBe(400);
  });
});
