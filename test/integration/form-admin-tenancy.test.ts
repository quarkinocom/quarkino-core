import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { editForm, getForm, removeForm } from "../../src/services/form/form-admin.service.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

/**
 * A form belongs to one organisation, and deleting one does not delete what it
 * collected (#846, #847).
 *
 * ## Why these two live in one file
 *
 * They met on `removeForm`, and together they were the whole incident: an
 * administrator of one tenant could destroy another tenant's entire lead
 * history for a form. Either one alone is serious; the composition is what made
 * both `priority::critical`.
 *
 * ## Why the tests are at the service and not over HTTP
 *
 * The defect is the service signature. `getForm`, `editForm` and `removeForm`
 * took no organisation, so they *could not* narrow — no amount of guarding in
 * the route would have helped, and a route-level test would prove the guard
 * rather than the read. The endpoint suite covers the same contract from the
 * outside in `test/endpoint/admin/`; this file covers the two defects from the
 * inside, and it is the one that fails if somebody re-widens a signature.
 *
 * ## What made this invisible for so long
 *
 * `listFormsPage` beside them takes an `organizationId` and applies
 * `whereForOrg`. The LIST was correct the whole time, so the surface behaved
 * exactly as a tenant-isolated one should right up to the moment somebody used
 * an id — and nobody browsing the panel ever would.
 *
 * The registry that exists to catch this exempted the read with a reason that
 * describes a DIFFERENT function: `form.repository.ts → findFormById` was
 * excused as "six callers including the public spec read", but the public spec
 * read calls `spec.repository.ts → findFormById`, an identically-named function
 * over a `global_()` model. The Form one had four call sites — the three admin
 * reads here, and the shipping delivery-window service.
 */

const uid = () => Math.random().toString(36).slice(2, 10);

const org = () => prisma.organization.create({ data: { key: `o-${uid()}`, name: "O" } });

const formIn = (organizationId: string, title = "Contact us") =>
  prisma.form.create({
    data: {
      organizationId,
      slug: `f-${uid()}`,
      title,
      status: "PUBLISHED",
      honeypotKey: "company_website",
      notifyEmails: ["leads@tenant.test"],
    },
  });

const submissionFor = (formId: string, organizationId: string) =>
  prisma.formSubmission.create({
    data: {
      formId,
      organizationId,
      contactEmail: "buyer@example.test",
      valuesJson: [{ key: "message", label: "Message", type: "TEXT", value: "hello" }],
    },
  });

describe("an admin form is readable only inside its own organisation (#846)", () => {
  beforeEach(async () => resetDatabase());

  it("🔴 a form owned by another organisation is not readable", async () => {
    const [a, b] = await Promise.all([org(), org()]);
    const hers = await formIn(b.id, "B's sales enquiry");

    await expect(getForm(hers.id, a.id)).rejects.toThrow();
    // And the owner still reads it, so the refusal is about the tenant and not
    // about the id being unreadable to everyone.
    expect((await getForm(hers.id, b.id)).title).toBe("B's sales enquiry");
  });

  it("🔴 the refusal is a NOT FOUND, so an id cannot be used to enumerate", async () => {
    // 403 would confirm the row exists. A real operator has no way to know
    // another tenant's id either way, so the two answers are the same to them
    // and different to somebody guessing.
    const [a, b] = await Promise.all([org(), org()]);
    const hers = await formIn(b.id);

    const foreign = await getForm(hers.id, a.id).catch((error: unknown) => error);
    const absent = await getForm("no-such-form-id", a.id).catch((error: unknown) => error);

    expect((foreign as { statusCode?: number }).statusCode).toBe(404);
    expect((absent as { statusCode?: number }).statusCode).toBe(404);
    expect((foreign as { messageKey?: string }).messageKey).toBe(
      (absent as { messageKey?: string }).messageKey,
    );
  });

  it("🔴 another organisation's form cannot be EDITED, and is unchanged after the attempt", async () => {
    const [a, b] = await Promise.all([org(), org()]);
    const hers = await formIn(b.id, "B's title");

    await expect(editForm(hers.id, { title: "A took this" }, a.id)).rejects.toThrow();

    expect((await prisma.form.findUnique({ where: { id: hers.id } }))?.title).toBe("B's title");
  });

  it("🔴 another organisation's form cannot be DELETED, and survives the attempt", async () => {
    // The status code alone cannot tell a refusal from a delete-then-complain.
    // The row is the only thing that proves the check ran first.
    const [a, b] = await Promise.all([org(), org()]);
    const hers = await formIn(b.id);

    await expect(removeForm(hers.id, a.id)).rejects.toThrow();

    expect(await prisma.form.findUnique({ where: { id: hers.id } })).not.toBeNull();
  });

  it("🔴 the two secrets that made the read worse than a disclosure stay inside the tenant", async () => {
    // `notifyEmails` is where the tenant's leads are sent. `honeypotKey` is the
    // hidden field their public form uses to catch bots — knowing it is exactly
    // what lets a spammer fill every field except that one.
    const [a, b] = await Promise.all([org(), org()]);
    const hers = await formIn(b.id);

    const leaked = await getForm(hers.id, a.id).catch(() => null);
    expect(leaked).toBeNull();

    const own = await getForm(hers.id, b.id);
    expect(JSON.stringify(own)).toContain("company_website");
  });

  it("an organisation reads its own forms exactly as before", async () => {
    // Non-vacuity: a scoped read that refused everything would pass every test
    // above and break the product.
    const mine = await formIn(ROOT_ORGANIZATION_ID, "Root's form");
    expect((await getForm(mine.id, ROOT_ORGANIZATION_ID)).title).toBe("Root's form");
    expect((await editForm(mine.id, { title: "Renamed" }, ROOT_ORGANIZATION_ID)).title).toBe(
      "Renamed",
    );
    await removeForm(mine.id, ROOT_ORGANIZATION_ID);
    expect(await prisma.form.findUnique({ where: { id: mine.id } })).toBeNull();
  });
});

describe("deleting a form never deletes what it collected (#847)", () => {
  beforeEach(async () => resetDatabase());

  it("🔴 a form holding submissions is refused, and both survive", async () => {
    const a = await org();
    const form = await formIn(a.id);
    await submissionFor(form.id, a.id);

    await expect(removeForm(form.id, a.id)).rejects.toThrow();

    expect(await prisma.form.findUnique({ where: { id: form.id } })).not.toBeNull();
    expect(await prisma.formSubmission.count({ where: { formId: form.id } })).toBe(1);
  });

  it("🔴 the refusal is a CONFLICT naming the reason, not a generic failure", async () => {
    const a = await org();
    const form = await formIn(a.id);
    await submissionFor(form.id, a.id);

    const error = await removeForm(form.id, a.id).catch((e: unknown) => e);
    expect((error as { statusCode?: number }).statusCode).toBe(409);
    expect((error as { messageKey?: string }).messageKey).toBe("form.form_has_submissions");
  });

  it("🔴 one submission is enough — the cascade does not need a crowd", async () => {
    // `FormSubmission.form` is `onDelete: Cascade`, so the count that matters is
    // one, not many. A guard written against "several" would let the single
    // lead through, and a single lead is still a person's name and address.
    const a = await org();
    const form = await formIn(a.id);
    await submissionFor(form.id, a.id);

    await expect(removeForm(form.id, a.id)).rejects.toThrow();
    expect(await prisma.formSubmission.count()).toBe(1);
  });

  it("a form that never collected anything is still deletable", async () => {
    // Non-vacuity again, and the reason a soft delete was not chosen: the verb
    // still works where it is safe, so nothing had to learn to exclude a
    // tombstone.
    const a = await org();
    const form = await formIn(a.id);

    await removeForm(form.id, a.id);
    expect(await prisma.form.findUnique({ where: { id: form.id } })).toBeNull();
  });

  it("another form's submissions do not make this one undeletable", async () => {
    const a = await org();
    const [empty, busy] = await Promise.all([formIn(a.id), formIn(a.id)]);
    await submissionFor(busy.id, a.id);

    await removeForm(empty.id, a.id);

    expect(await prisma.form.findUnique({ where: { id: empty.id } })).toBeNull();
    expect(await prisma.formSubmission.count({ where: { formId: busy.id } })).toBe(1);
  });
});
