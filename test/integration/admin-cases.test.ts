import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

// Badge counts are cached org-wide for a short TTL; no-op the cache so the
// nav-badge assertions resolve live (the shared test Redis would otherwise serve
// a stale count from an earlier case — the standing M21 nav-test gotcha).
vi.mock("../../src/lib/cache/nav-badge-cache.js", () => ({
  getCachedNavBadge: async () => null,
  setCachedNavBadge: async () => {},
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

/** A case-enabled type with a strict draft→submitted→approved flow. */
function caseConfig() {
  return {
    case: {
      enabled: true,
      label: "Migration case",
      formSlug: "intake",
      statuses: ["draft", "submitted", "approved"],
      initialStatus: "draft",
      terminalStatuses: ["approved"],
      transitions: { draft: ["submitted"], submitted: ["approved"] },
      guestTracking: true,
    },
  };
}

describe("admin case CRM /admin/cases (M22 T22.6)", () => {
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

  async function admin(adminRole: "SUPPORT" | "EDITOR" | "SUPER_ADMIN") {
    const u = await prisma.user.create({
      data: {
        email: `${adminRole}-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
      },
    });
    await giveSystemRole(u.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
    return { id: u.id, cookie: `access_token=${app.jwt.sign({ userId: u.id })}` };
  }

  async function customer(email = `c-${Math.random().toString(36).slice(2)}@x.com`) {
    const u = await prisma.user.create({ data: { email, role: "CUSTOMER" } });
    return { id: u.id, email, cookie: `access_token=${app.jwt.sign({ userId: u.id })}` };
  }

  async function intakeForm() {
    const nameField = await prisma.formFieldDefinition.create({
      data: {
        key: `full_name_${Math.random().toString(36).slice(2)}`,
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
        fields: { create: [{ fieldId: nameField.id, sortOrder: 0, required: true }] },
      },
    });
    return nameField.key;
  }

  async function caseType() {
    const type = await prisma.contentType.create({
      data: {
        key: `program-${Math.random().toString(36).slice(2)}`,
        name: "Program",
        kind: "COLLECTION",
        config: caseConfig(),
      },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Study visa",
        slug: `study-${Math.random().toString(36).slice(2)}`,
        status: "PUBLISHED",
        data: {},
      },
    });
    return { type, entry };
  }

  /** Open a case for `cust` and (optionally) submit it, returning its id + code. */
  async function openCase(
    cust: { cookie: string },
    ctx: { typeKey: string; slug: string; nameKey: string },
    submit = true,
  ) {
    const created = await app.inject({
      method: "POST",
      url: "/me/cases",
      headers: { cookie: cust.cookie },
      payload: { type: ctx.typeKey, slug: ctx.slug, data: { [ctx.nameKey]: "Ada" } },
    });
    const id = created.json().id as string;
    if (submit) {
      await app.inject({
        method: "POST",
        url: `/me/cases/${id}/submit`,
        headers: { cookie: cust.cookie },
      });
    }
    return id;
  }

  it("lists, opens, and assigns a case; the my-cases filter works", async () => {
    const nameKey = await intakeForm();
    const { type, entry } = await caseType();
    const officer = await admin("SUPPORT");
    const assignee = await admin("SUPPORT");
    const cust = await customer();
    const id = await openCase(cust, { typeKey: type.key, slug: entry.slug, nameKey });

    const list = await app.inject({
      method: "GET",
      url: "/admin/cases",
      headers: { cookie: officer.cookie },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().total).toBe(1);
    expect(list.json().items[0]).toMatchObject({ id, ownerEmail: cust.email, typeKey: type.key });

    const detail = await app.inject({
      method: "GET",
      url: `/admin/cases/${id}`,
      headers: { cookie: officer.cookie },
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().entryTitle).toBe("Study visa");
    expect(Array.isArray(detail.json().timeline)).toBe(true);

    const assign = await app.inject({
      method: "POST",
      url: `/admin/cases/${id}/assign`,
      headers: { cookie: officer.cookie },
      payload: { assigneeId: assignee.id },
    });
    expect(assign.statusCode).toBe(200);

    const mine = await app.inject({
      method: "GET",
      url: `/admin/cases?assignedToId=${assignee.id}`,
      headers: { cookie: officer.cookie },
    });
    expect(mine.json().total).toBe(1);
    const other = await app.inject({
      method: "GET",
      url: `/admin/cases?assignedToId=${officer.id}`,
      headers: { cookie: officer.cookie },
    });
    expect(other.json().total).toBe(0);
  });

  it("rejects an assignee who can't manage cases (400)", async () => {
    const nameKey = await intakeForm();
    const { type, entry } = await caseType();
    const officer = await admin("SUPPORT");
    const cust = await customer();
    const id = await openCase(cust, { typeKey: type.key, slug: entry.slug, nameKey });

    // an EDITOR lacks cases:manage → not a valid assignee
    const editor = await admin("EDITOR");
    const bad = await app.inject({
      method: "POST",
      url: `/admin/cases/${id}/assign`,
      headers: { cookie: officer.cookie },
      payload: { assigneeId: editor.id },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("changes status per config (timeline + notify) and rejects an illegal move (409)", async () => {
    const nameKey = await intakeForm();
    const { type, entry } = await caseType();
    const officer = await admin("SUPPORT");
    const cust = await customer();
    const id = await openCase(cust, { typeKey: type.key, slug: entry.slug, nameKey });
    vi.clearAllMocks();

    // submitted → approved is allowed
    const ok = await app.inject({
      method: "PATCH",
      url: `/admin/cases/${id}/status`,
      headers: { cookie: officer.cookie },
      payload: { status: "approved", note: "all good" },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().status).toBe("approved");
    // The inbox row is no longer written here (M41 T41.3b): the case feature
    // EMITS the event and the inbox provider writes the row, like every other
    // channel. `notify` is mocked in this file, so asserting a row would be
    // asserting the coupling the milestone removed. What the case feature owes
    // is the event, with the context the inbox row is built from.
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "case.status_changed",
      expect.anything(),
      expect.anything(),
    );
    const timeline = await prisma.caseEvent.findMany({
      where: { caseId: id, type: "status_changed" },
    });
    expect(timeline).toHaveLength(1);

    // approved is terminal + not in transitions → illegal move
    const illegal = await app.inject({
      method: "PATCH",
      url: `/admin/cases/${id}/status`,
      headers: { cookie: officer.cookie },
      payload: { status: "submitted" },
    });
    expect(illegal.statusCode).toBe(409);
  });

  it("denies a non-cases:manage admin everywhere (routes + bulk + search)", async () => {
    const nameKey = await intakeForm();
    const { type, entry } = await caseType();
    const officer = await admin("SUPPORT");
    const editor = await admin("EDITOR");
    const cust = await customer();
    const id = await openCase(cust, { typeKey: type.key, slug: entry.slug, nameKey });

    for (const [method, url] of [
      ["GET", "/admin/cases"],
      ["GET", `/admin/cases/${id}`],
    ] as const) {
      const res = await app.inject({ method, url, headers: { cookie: editor.cookie } });
      expect(res.statusCode).toBe(403);
    }
    const patch = await app.inject({
      method: "PATCH",
      url: `/admin/cases/${id}/status`,
      headers: { cookie: editor.cookie },
      payload: { status: "approved" },
    });
    expect(patch.statusCode).toBe(403);

    // cases resources never surface in the editor's bulk menu (403), but do for the officer
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/admin/bulk/cases/actions",
          headers: { cookie: editor.cookie },
        })
      ).statusCode,
    ).toBe(403);
    const officerActions = await app.inject({
      method: "GET",
      url: "/admin/bulk/cases/actions",
      headers: { cookie: officer.cookie },
    });
    expect(officerActions.statusCode).toBe(200);
    expect(officerActions.json().actions.map((a: { action: string }) => a.action)).toContain(
      "set_status",
    );

    // global search: the officer finds the case; the editor's search omits the cases group
    const code = (
      await app.inject({
        method: "GET",
        url: `/admin/cases/${id}`,
        headers: { cookie: officer.cookie },
      })
    ).json().trackingCode as string;
    const officerSearch = await app.inject({
      method: "GET",
      url: `/admin/search?q=${encodeURIComponent(code)}`,
      headers: { cookie: officer.cookie },
    });
    expect(
      officerSearch.json().groups.some((g: { provider: string }) => g.provider === "cases"),
    ).toBe(true);
    const editorSearch = await app.inject({
      method: "GET",
      url: `/admin/search?q=${encodeURIComponent(code)}`,
      headers: { cookie: editor.cookie },
    });
    expect(
      editorSearch.json().groups.some((g: { provider: string }) => g.provider === "cases"),
    ).toBe(false);
  });

  it("bulk set_status runs partial-success with per-user emails suppressed", async () => {
    const nameKey = await intakeForm();
    const { type, entry } = await caseType();
    const officer = await admin("SUPPORT");
    const a = await customer();
    const b = await customer();
    const submitted = await openCase(a, { typeKey: type.key, slug: entry.slug, nameKey }, true);
    const draft = await openCase(b, { typeKey: type.key, slug: entry.slug, nameKey }, false);
    vi.clearAllMocks();

    const res = await app.inject({
      method: "POST",
      url: "/admin/bulk/cases",
      headers: { cookie: officer.cookie },
      payload: { action: "set_status", ids: [submitted, draft], params: { status: "approved" } },
    });
    expect(res.statusCode).toBe(200);
    // submitted→approved succeeds; draft→approved is illegal per config → fails individually
    expect(res.json().succeeded).toBe(1);
    expect(res.json().failed).toBe(1);

    // D1: no per-user status EMAIL during a bulk run — a hundred at once is the
    // complaint the suppression exists for — but the customer is still told.
    //
    // Before M41 those were two code paths and the suppression only reached the
    // email; the inbox row came from a separate direct write. Now they are one
    // path, so the producer narrows the send to the inbox KIND instead, and the
    // behaviour is the same from the customer's side.
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "case.status_changed",
      expect.anything(),
      expect.objectContaining({ onlyKinds: ["inbox"] }),
    );
    expect(mockNotify.notify).not.toHaveBeenCalledWith(
      "case.status_changed",
      expect.anything(),
      expect.not.objectContaining({ onlyKinds: expect.anything() }),
    );
  });

  it("nav badges show open-case + pending-doc counts for an officer (fail-soft)", async () => {
    const nameKey = await intakeForm();
    const { type, entry } = await caseType();
    const officer = await admin("SUPPORT");
    const cust = await customer();
    const id = await openCase(cust, { typeKey: type.key, slug: entry.slug, nameKey });

    // a pending document on the case → the document-review badge
    const asset = await prisma.asset.create({
      data: {
        kind: "RAW",
        storageKey: `k-${Math.random().toString(36).slice(2)}`,
        mimeType: "application/pdf",
        sizeBytes: 10,
        originalName: "passport.pdf",
        checksum: `sum-${Math.random().toString(36).slice(2)}`,
        isPrivate: true,
      },
    });
    await prisma.caseDocument.create({
      data: { userId: cust.id, caseId: id, type: "passport", assetId: asset.id },
    });

    const nav = await app.inject({
      method: "GET",
      url: "/admin/navigation",
      headers: { cookie: officer.cookie },
    });
    const groups = nav.json().groups as { key: string; items: { key: string; badge?: number }[] }[];
    const items = groups.flatMap((g) => g.items);
    const open = items.find((i) => i.key === "engagement.cases");
    const docs = items.find((i) => i.key === "engagement.case_documents");
    expect(open?.badge).toBe(1);
    expect(docs?.badge).toBe(1);
  });
});
