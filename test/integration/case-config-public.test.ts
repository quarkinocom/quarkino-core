import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { resolveCaseConfig, validateCaseData } =
  await import("../../src/services/case/case-config.service.js");

const CASE_CONFIG = {
  case: {
    enabled: true,
    label: "Migration case",
    formSlug: "case-intake",
    statuses: ["draft", "submitted", "approved"],
    initialStatus: "draft",
    terminalStatuses: ["approved"],
    requiredDocTypes: [{ key: "identity", label: "ID", required: true }],
    guestTracking: true,
  },
};

/** A published form with one required text field + one optional field. */
async function seedIntakeForm() {
  const fullName = await prisma.formFieldDefinition.create({
    data: {
      key: `full_name_${Math.random().toString(36).slice(2)}`,
      label: "Full name",
      type: "TEXT",
      requiredByDefault: true,
    },
  });
  const notes = await prisma.formFieldDefinition.create({
    data: { key: `notes_${Math.random().toString(36).slice(2)}`, label: "Notes", type: "TEXTAREA" },
  });
  return prisma.form.create({
    data: {
      slug: "case-intake",
      title: "Case intake",
      status: "PUBLISHED",
      fields: {
        create: [
          { fieldId: fullName.id, sortOrder: 0, required: true },
          { fieldId: notes.id, sortOrder: 1 },
        ],
      },
    },
    include: { fields: { include: { field: true } } },
  });
}

async function caseType() {
  const type = await prisma.contentType.create({
    data: {
      key: `program-${Math.random().toString(36).slice(2)}`,
      name: "Program",
      kind: "COLLECTION",
      config: CASE_CONFIG,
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

describe("case config (T22.2)", () => {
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

  it("public case-form read returns the fields + statuses + checklist", async () => {
    await seedIntakeForm();
    const { type, entry } = await caseType();
    const res = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/case-form`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.statuses).toEqual(["draft", "submitted", "approved"]);
    expect(body.initialStatus).toBe("draft");
    expect(body.guestTracking).toBe(true);
    expect(body.requiredDocTypes[0]).toMatchObject({ key: "identity", required: true });
    expect((body.fields as { key: string }[]).length).toBe(2);
  });

  it("an unpublished form is unpublished on the case surface too (#926)", async () => {
    /*
     * 🔴 `getCaseFormFields` used a status-blind `findFormBySlug`, so a form
     * still in DRAFT had its fields served on the public case surface while
     * `/forms/{slug}` refused the same form. One surface's draft was another
     * surface's live form.
     *
     * AC1 is asserted by COMPARING the two surfaces rather than by pinning a
     * number on one of them: the claim is that they agree, and only a
     * comparison can see a disagreement.
     */
    const form = await seedIntakeForm();
    const { type, entry } = await caseType();
    await prisma.form.update({ where: { id: form.id }, data: { status: "DRAFT" } });

    const onCase = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/case-form`,
    });
    const onForms = await app.inject({ method: "GET", url: `/forms/${form.slug}` });

    expect(onForms.statusCode, "the control: the form surface already refused").toBe(404);
    expect(onCase.statusCode).toBe(onForms.statusCode);
    expect(onCase.json().error?.messageKey ?? onCase.json().error?.code).toBe(
      onForms.json().error?.messageKey ?? onForms.json().error?.code,
    );

    // AC4 — the panel still sees the draft, or the repair has made drafts
    // unadministrable. Named here so the exemption is visible beside the fix.
    const su = await prisma.user.create({ data: { email: "su-926@x.com", role: "ADMIN" } });
    await giveSystemRole(su.id, "super_admin");
    const cookie = `access_token=${app.jwt.sign({ userId: su.id })}`;
    const meta = await app.inject({
      method: "GET",
      url: `/admin/field-metadata/form/${form.slug}`,
      headers: { cookie },
    });
    expect(meta.statusCode, "an admin must still be able to describe a draft").toBe(200);
  });

  it("a published form is served identically by both surfaces (#926 AC2)", async () => {
    const form = await seedIntakeForm();
    const { type, entry } = await caseType();

    const onCase = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/case-form`,
    });
    const onForms = await app.inject({ method: "GET", url: `/forms/${form.slug}` });
    expect(onCase.statusCode).toBe(200);
    expect(onForms.statusCode).toBe(200);

    // The same field list, key for key and in the same order — the surfaces
    // agree on what the form IS, not merely on whether it exists.
    const keysOn = (body: { fields: { key: string }[] }) => body.fields.map((f) => f.key);
    expect(keysOn(onCase.json())).toEqual(keysOn(onForms.json()));
  });

  it("404 when the type is not a case type", async () => {
    const type = await prisma.contentType.create({
      data: {
        key: `plain-${Math.random().toString(36).slice(2)}`,
        name: "Plain",
        kind: "COLLECTION",
      },
    });
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "x", slug: "x", status: "PUBLISHED", data: {} },
    });
    const res = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/case-form`,
    });
    expect(res.statusCode).toBe(404);
  });

  it("validateCaseData enforces the form (422 on a missing required field)", async () => {
    const form = await seedIntakeForm();
    const nameKey = form.fields[0]!.field.key;
    const cfg = resolveCaseConfig(CASE_CONFIG)!;
    // valid
    const clean = await validateCaseData(cfg, { [nameKey]: "Ada Lovelace" });
    expect(clean[nameKey]).toBe("Ada Lovelace");
    // missing required → ValidationError (422)
    await expect(validateCaseData(cfg, {})).rejects.toMatchObject({ statusCode: 422 });
  });

  it("rejects a case.formSlug that isn't a published form (400) on content-type edit", async () => {
    const su = await prisma.user.create({
      data: { email: "su@x.com", role: "ADMIN" },
    });
    await giveSystemRole(su.id, "super_admin");
    const cookie = `access_token=${app.jwt.sign({ userId: su.id })}`;
    const type = await prisma.contentType.create({
      data: { key: `p-${Math.random().toString(36).slice(2)}`, name: "P", kind: "COLLECTION" },
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/content-types/${type.id}`,
      headers: { cookie },
      payload: { config: { case: { ...CASE_CONFIG.case, formSlug: "does-not-exist" } } },
    });
    // 422 naming the path, not a bare 400 (#1099).
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.fields).toHaveProperty("config.case.formSlug");
  });
});
