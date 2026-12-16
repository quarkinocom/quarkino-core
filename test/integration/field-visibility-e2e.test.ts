import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Conditional visibility, end to end on the two surfaces that store one
 * (M58 T58.2, #188).
 *
 * `test/unit/field-visibility.test.ts` asserts the ENGINE's answers. This file
 * asserts the three things a unit test cannot see: that the condition survives
 * a round trip through a JSON column, that a definition carrying a broken one
 * is refused by the endpoint rather than by a function nobody calls, and — the
 * one that matters most — AC 6.
 *
 * ## 🔒 AC 6: hiding is presentation, not access control
 *
 * A value already stored in a field that has since become hidden is still
 * returned to anyone entitled to read it. That is not an oversight to be
 * tightened later; it is the boundary this feature is defined by. Conflating
 * the two is how a "hidden" salary field ends up readable in the API — the
 * author believes a condition protected it, and nothing ever said otherwise.
 * Whoever needs the value withheld needs a READ CAPABILITY (T58.3, #192), and
 * the assertion below exists so that anybody who "fixes" this has to delete a
 * test that says why.
 *
 * ## Why only content and forms carry a condition
 *
 * They are the two surfaces with no presence mechanism of their own. A profile
 * field already decides who sees it from `involvedRoleIds`, a spec sheet from
 * `EntrySpec`'s per-entry hide lists, and a setting is validated one key at a
 * time and so has no siblings to depend on. Promoting a SECOND presence
 * mechanism into a surface that has one is the duplication T58.8 exists to
 * remove, and it would be odd to create it in the same milestone.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin, asAdminWithCapability } = await import("../helpers/actors.js");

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

/** A published form whose `vat` field is shown only while `has_company` is ticked. */
async function seedConditionalForm() {
  const flag = await prisma.formFieldDefinition.create({
    data: { key: "has_company", label: "Buying for a company?", type: "CHECKBOX" },
  });
  const vat = await prisma.formFieldDefinition.create({
    data: { key: "vat", label: "VAT number", type: "TEXT" },
  });
  // A submission needs a contact address; it is not part of what is under test.
  const email = await prisma.formFieldDefinition.create({
    data: { key: "email", label: "Email", type: "EMAIL" },
  });
  await prisma.form.create({
    data: {
      slug: "trade-account",
      title: "Trade account",
      status: "PUBLISHED",
      fields: {
        create: [
          { fieldId: email.id, sortOrder: 0, required: true },
          { fieldId: flag.id, sortOrder: 1, required: false },
          {
            fieldId: vat.id,
            sortOrder: 2,
            // Required, and that is the point: AC 2 says the obligation does
            // not apply while the field is hidden.
            required: true,
            visibleWhen: { field: "has_company", equals: true },
          },
        ],
      },
    },
  });
}

const submit = (values: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: "/forms/trade-account/submissions",
    payload: { values: { email: "buyer@example.test", ...values } },
  });

describe("a form field shown only when a sibling agrees (T58.2)", () => {
  it("🔴 AC 2 — the hidden field's `required` does not block a submission", async () => {
    await seedConditionalForm();

    const res = await submit({ has_company: false });

    expect(res.statusCode, res.payload).toBe(201);
    const [submission] = await prisma.formSubmission.findMany();
    const cleaned = submission?.valuesJson as { key: string }[];
    // AC 4, at the level it is observable: the snapshot carries no answer for a
    // question that was not asked.
    expect(cleaned.map((value) => value.key)).toEqual(["email", "has_company"]);
  });

  it("🔴 AC 3 — an answer submitted for the hidden field is REFUSED", async () => {
    await seedConditionalForm();

    const res = await submit({ has_company: false, vat: "IT01234567890" });

    expect(res.statusCode).toBe(422);
    expect(JSON.stringify(res.json())).toContain("vat");
    // Nothing stored — the refusal is the whole outcome, not a partial write.
    expect(await prisma.formSubmission.count()).toBe(0);
  });

  it("with the condition met the field is required again", async () => {
    await seedConditionalForm();

    expect((await submit({ has_company: true })).statusCode).toBe(422);
    const ok = await submit({ has_company: true, vat: "IT01234567890" });
    expect(ok.statusCode, ok.payload).toBe(201);
  });

  it("AC 7 — the public definition carries the condition, so the browser evaluates the server's rule", async () => {
    await seedConditionalForm();

    const res = await app.inject({ method: "GET", url: "/forms/trade-account" });

    expect(res.statusCode).toBe(200);
    const fields = res.json().fields as { key: string; visibleWhen: unknown }[];
    expect(fields.find((field) => field.key === "vat")?.visibleWhen).toEqual({
      field: "has_company",
      equals: true,
    });
    expect(fields.find((field) => field.key === "has_company")?.visibleWhen).toBeNull();
  });

  it("🔴 AC 5 — a form whose condition names a field it does not have is refused", async () => {
    const admin = await asAdmin(app);
    const name = await prisma.formFieldDefinition.create({
      data: { key: "full_name", label: "Full name", type: "TEXT" },
    });

    const res = await app.inject({
      method: "POST",
      url: "/admin/forms",
      headers: { cookie: admin.cookie },
      payload: {
        slug: "broken",
        title: "Broken",
        fields: [{ fieldId: name.id, visibleWhen: { field: "nowhere", equals: true } }],
      },
    });

    expect(res.statusCode).toBe(422);
    expect(JSON.stringify(res.json())).toContain("nowhere");
    expect(await prisma.form.count()).toBe(0);
  });

  it("🔴 AC 5 — a cycle is refused, and the message names the ring", async () => {
    const admin = await asAdmin(app);
    const a = await prisma.formFieldDefinition.create({
      data: { key: "a", label: "A", type: "CHECKBOX" },
    });
    const b = await prisma.formFieldDefinition.create({
      data: { key: "b", label: "B", type: "CHECKBOX" },
    });

    const res = await app.inject({
      method: "POST",
      url: "/admin/forms",
      headers: { cookie: admin.cookie },
      payload: {
        slug: "looping",
        title: "Looping",
        fields: [
          { fieldId: a.id, visibleWhen: { field: "b", equals: true } },
          { fieldId: b.id, visibleWhen: { field: "a", equals: true } },
        ],
      },
    });

    expect(res.statusCode).toBe(422);
    // A cycle discovered while validating a submission is a request that hangs.
    // Discovered here it is a message an operator can act on.
    const body = JSON.stringify(res.json());
    expect(body).toContain("a");
    expect(body).toContain("b");
    expect(await prisma.form.count()).toBe(0);
  });
});

describe("a content field shown only when a sibling agrees (T58.2)", () => {
  async function seedConditionalType() {
    const admin = await asAdmin(app);
    const type = await prisma.contentType.create({
      data: { key: "offer", name: "Offer", kind: "COLLECTION" },
    });
    const flag = await prisma.contentFieldDefinition.create({
      data: { key: "on_sale", label: "On sale", type: "BOOLEAN" },
    });
    const price = await prisma.contentFieldDefinition.create({
      data: { key: "sale_price", label: "Sale price", type: "NUMBER" },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: type.id, fieldId: flag.id, sortOrder: 0 },
    });
    return { admin, type, flag, price };
  }

  it("attaches a condition, reports it back, and refuses one that names nothing", async () => {
    const { admin, type, price } = await seedConditionalType();

    const bad = await app.inject({
      method: "POST",
      url: `/admin/content-types/${type.id}/fields`,
      headers: { cookie: admin.cookie },
      payload: { fieldId: price.id, visibleWhen: { field: "nowhere", equals: true } },
    });
    expect(bad.statusCode).toBe(422);

    const ok = await app.inject({
      method: "POST",
      url: `/admin/content-types/${type.id}/fields`,
      headers: { cookie: admin.cookie },
      payload: { fieldId: price.id, visibleWhen: { field: "on_sale", equals: true } },
    });
    expect(ok.statusCode, ok.payload).toBe(200);
    const attached = ok
      .json()
      .contentType.fields.find((field: { key: string }) => field.key === "sale_price");
    expect(attached.visibleWhen).toEqual({ field: "on_sale", equals: true });
  });

  it("AC 7 — the metadata document reports the condition", async () => {
    const { admin, type, price } = await seedConditionalType();
    await app.inject({
      method: "POST",
      url: `/admin/content-types/${type.id}/fields`,
      headers: { cookie: admin.cookie },
      payload: { fieldId: price.id, visibleWhen: { field: "on_sale", equals: true } },
    });

    const res = await app.inject({
      method: "GET",
      url: `/admin/field-metadata/content/${type.key}`,
      headers: { cookie: admin.cookie },
    });

    expect(res.statusCode).toBe(200);
    const fields = res.json().fields as { key: string; visibleWhen: unknown }[];
    expect(fields.find((field) => field.key === "sale_price")?.visibleWhen).toEqual({
      field: "on_sale",
      equals: true,
    });
  });

  it("refuses to detach a field another field's condition depends on", async () => {
    // The way a dangling condition would otherwise arrive without anybody
    // editing a condition.
    const { admin, type, flag, price } = await seedConditionalType();
    await app.inject({
      method: "POST",
      url: `/admin/content-types/${type.id}/fields`,
      headers: { cookie: admin.cookie },
      payload: { fieldId: price.id, visibleWhen: { field: "on_sale", equals: true } },
    });

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/content-types/${type.id}/fields/${flag.id}`,
      headers: { cookie: admin.cookie },
    });

    expect(res.statusCode).toBe(409);
    expect(JSON.stringify(res.json())).toContain("sale_price");
  });

  it("🔒 AC 6 — a value stored in a field that LATER became hidden is still readable", async () => {
    // The assertion this whole file exists for. An entry saved before the
    // condition was written keeps its value, and every reader entitled to the
    // entry still receives it: hiding is presentation, and the panel is what
    // acts on it. Anyone who needs the value withheld needs T58.3's read
    // capability — and has to delete this test to pretend otherwise.
    const { admin, type, price } = await seedConditionalType();
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        slug: "winter",
        urlEncode: "winter-en",
        title: "Winter",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: { on_sale: false, sale_price: 4200 },
      },
    });

    await app.inject({
      method: "POST",
      url: `/admin/content-types/${type.id}/fields`,
      headers: { cookie: admin.cookie },
      payload: { fieldId: price.id, visibleWhen: { field: "on_sale", equals: true } },
    });

    const res = await app.inject({
      method: "GET",
      url: `/admin/entries/${entry.id}`,
      headers: { cookie: admin.cookie },
    });

    expect(res.statusCode, res.payload).toBe(200);
    expect(
      res.json().entry.data.sale_price,
      "a hidden field's stored value must still reach a reader entitled to it — " +
        "hiding is presentation, and withholding a value is T58.3's job",
    ).toBe(4200);
  });
});

describe("the metadata's tabs (M58 T58.7, #175)", () => {
  it("🔴 AC 5 — a group whose every field is withheld is not offered as an empty tab", async () => {
    // The composition of T58.7 with T58.2 and T58.3, and it is the reason the
    // tab list is derived rather than declared: an empty tab is worse than a
    // missing one, because the reader clicks it, finds nothing, and cannot tell
    // that from a page that failed to load.
    const admin = await asAdmin(app);
    const type = await prisma.contentType.create({
      data: { key: "offer", name: "Offer", kind: "COLLECTION" },
    });
    const headline = await prisma.contentFieldDefinition.create({
      data: { key: "headline", label: "Headline", type: "TEXT" },
    });
    const margin = await prisma.contentFieldDefinition.create({
      data: { key: "margin", label: "Margin", type: "NUMBER" },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: type.id, fieldId: headline.id, sortOrder: 0, group: "general" },
    });
    await prisma.contentTypeField.create({
      data: {
        contentTypeId: type.id,
        fieldId: margin.id,
        sortOrder: 1,
        // The only field in the `internal` tab, and only some operators may
        // read it.
        group: "internal",
        readPermission: "orders.view",
      },
    });

    const full = await app.inject({
      method: "GET",
      url: `/admin/field-metadata/content/${type.key}`,
      headers: { cookie: admin.cookie },
    });
    expect(full.statusCode, full.payload).toBe(200);
    expect((full.json().groups as { key: string }[]).map((g) => g.key)).toEqual([
      "general",
      "internal",
    ]);

    const stranger = await asAdminWithCapability(app, ["content:manage"]);
    const narrowed = await app.inject({
      method: "GET",
      url: `/admin/field-metadata/content/${type.key}`,
      headers: { cookie: stranger.cookie },
    });
    expect(narrowed.statusCode).toBe(200);
    const body = narrowed.json() as {
      fields: { key: string; group: string }[];
      groups: { key: string }[];
    };
    expect(body.fields.map((f) => f.key)).toEqual(["headline"]);
    expect(
      body.groups.map((g) => g.key),
      "the `internal` tab held only a field this reader may not see",
    ).toEqual(["general"]);
    // AC 1 — the tab carries a message key, so the panel does not name it.
    expect(full.json().groups[0]).toMatchObject({
      key: "general",
      messageKey: "field_group.general",
    });
  });
});
