import { prisma } from "../../database/prisma.js";
import { countSubmissionsForForm } from "./form-submission.repository.js";
import { whereForOrg } from "../../services/authz/scope.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { FormStatus } from "../../generated/prisma/enums.js";
import type { OrgReach } from "../../services/authz/org-reach.js";
import type { FieldCondition } from "../../services/fields/types.js";

/** Form always loaded with its ordered field assignments + each definition. */
const formInclude = {
  fields: {
    include: { field: true },
    orderBy: { sortOrder: "asc" },
  },
} satisfies Prisma.FormInclude;

export type FormWithFields = Prisma.FormGetPayload<{ include: typeof formInclude }>;

export interface FormScalarData {
  slug?: string;
  title?: string;
  description?: string | null;
  status?: FormStatus;
  ackSubject?: string | null;
  ackHeadline?: string | null;
  ackBody?: string | null;
  honeypotKey?: string | null;
  notifyEmails?: string[];
}

export interface AssignmentRow {
  fieldId: string;
  required: boolean;
  sortOrder: number;
  labelOverride: string | null;
  /** The visibility condition, already validated against the form's field set. */
  visibleWhen?: FieldCondition | null;
}

/**
 * Written key by key rather than spread, so the column can only ever hold the
 * two keys the contract declares. `DbNull` and not `null`: a nullable Json
 * column takes two different nulls in Prisma, and the JS one means "the JSON
 * value null" — which would store a condition whose every key is missing rather
 * than no condition at all.
 */
function toAssignmentWrite(assignments: AssignmentRow[]) {
  return assignments.map(({ visibleWhen, ...rest }) => ({
    ...rest,
    visibleWhen:
      visibleWhen == null
        ? Prisma.DbNull
        : { field: visibleWhen.field, equals: visibleWhen.equals },
  }));
}

function toScalarWrite(data: FormScalarData) {
  return {
    ...(data.slug !== undefined ? { slug: data.slug } : {}),
    ...(data.title !== undefined ? { title: data.title } : {}),
    ...(data.description !== undefined ? { description: data.description } : {}),
    ...(data.status !== undefined ? { status: data.status } : {}),
    ...(data.ackSubject !== undefined ? { ackSubject: data.ackSubject } : {}),
    ...(data.ackHeadline !== undefined ? { ackHeadline: data.ackHeadline } : {}),
    ...(data.ackBody !== undefined ? { ackBody: data.ackBody } : {}),
    ...(data.honeypotKey !== undefined ? { honeypotKey: data.honeypotKey } : {}),
    ...(data.notifyEmails !== undefined ? { notifyEmails: data.notifyEmails } : {}),
  };
}

export async function listFormsPage({
  skip,
  take,
  filter,
  orderBy,
  organizationId,
}: {
  skip: number;
  take: number;
  /** The list contract's date range and sort (#544 T544.4). */
  filter?: Prisma.FormWhereInput;
  orderBy?: Prisma.FormOrderByWithRelationInput[];
  /** The acting organisation (M33 T33.5b). */
  organizationId: string;
}) {
  const where = { ...(filter ?? {}), ...whereForOrg("own_org", organizationId) };
  const [rows, total] = await prisma.$transaction([
    prisma.form.findMany({
      where,
      include: formInclude,
      orderBy: orderBy ?? { createdAt: "asc" },
      skip,
      take,
    }),
    prisma.form.count({ where }),
  ]);
  return { rows, total };
}

/** The content types whose enquiry a form is (`config.case.formSlug`). */
export function findContentTypesUsingForm(slug: string) {
  return prisma.contentType.findMany({
    where: { config: { path: ["case", "formSlug"], equals: slug } },
    select: { id: true, key: true, name: true },
    orderBy: { key: "asc" },
  });
}

export function findFormById(id: string): Promise<FormWithFields | null> {
  return prisma.form.findUnique({ where: { id }, include: formInclude });
}

/**
 * One form, narrowed to the acting organisation (#846).
 *
 * `findFormById` above cannot narrow — it takes no organisation — and the three
 * admin reads used it, so an operator holding `forms:manage` in one tenant
 * could read, edit and DELETE another tenant's form while `listFormsPage`
 * beside it was correct the whole time. The list was right and nothing else
 * was, which is why nothing ever looked wrong.
 *
 * A separate function rather than an argument on that one, because its only
 * remaining caller is `delivery-window.service.ts`, which resolves the form a
 * shipping method points at and acts as the system rather than as an
 * organisation. Adding a required organisation there would mean inventing one.
 *
 * `findFirst`, not `findUnique`: a unique lookup cannot take a second
 * predicate, and a lookup that silently drops the tenancy clause is the bug
 * this function exists to close.
 */
export function findFormByIdForOrg(
  id: string,
  organizationId: string,
): Promise<FormWithFields | null> {
  return prisma.form.findFirst({
    where: { id, ...whereForOrg("own_org", organizationId) },
    include: formInclude,
  });
}

/**
 * Which caller is asking, and therefore whether a draft is visible (#926).
 *
 * `"public"` means anything an anonymous or customer request can reach; it sees
 * PUBLISHED forms only. `"admin"` is the panel, which must see drafts or it
 * cannot edit them.
 */
export type FormAudience = "public" | "admin";

/** What names a form beside something else: the forms among `slugs` that the reach covers. */
export function findFormNamesBySlug(slugs: readonly string[], reach: OrgReach) {
  return prisma.form.findMany({
    where: { slug: { in: [...slugs] }, ...whereForOrg(reach.orgScope, reach.organizationId) },
    select: { id: true, slug: true, title: true },
  });
}

/**
 * A form by slug, for an audience the caller must state.
 *
 * 🔒 The argument is REQUIRED, and that is the repair (#926). This was a bare
 * `findUnique` that never looked at `Form.status`, and four of its six callers
 * remembered to check the status themselves while the fifth did not:
 * `getCaseFormFields` served an unpublished form's fields to a public case
 * surface while `/forms/{slug}` refused the same form. One surface's draft was
 * another surface's live form.
 *
 * Stating the audience here rather than checking it there is the difference
 * between a convention and a guarantee. A rule policing "did you remember to
 * compare `status`" is a test that can be wrong about which callers are public;
 * a required parameter is a thing the next caller cannot forget, and the
 * compiler names every site the day it is added. The same argument W8.20 made
 * for `FilterAudience.fieldKeys`.
 *
 * `findFirst` rather than `findUnique` because the public narrowing is not part
 * of the unique key — `slug` is unique, so the two are the same query.
 */
export function findFormBySlug(
  slug: string,
  audience: FormAudience,
): Promise<FormWithFields | null> {
  return prisma.form.findFirst({
    where: { slug, ...(audience === "public" ? { status: "PUBLISHED" } : {}) },
    include: formInclude,
  });
}

/**
 * A PUBLISHED form as a storefront sees it (F-056): its own organisation's
 * when it declared one, the instance's whole set when it did not (#1106).
 *
 * A slug is unique across the instance, so without the narrowing every shop's
 * site answered every other shop's form — and took submissions, files and
 * acknowledgement mails for it.
 */
export function findPublicForm(
  slug: string,
  storefront: string | null,
): Promise<FormWithFields | null> {
  return storefront
    ? findFormBySlugForOrg(slug, storefront, "public")
    : findFormBySlug(slug, "public");
}

/**
 * A form by slug, inside one organisation — drafts included, for the panel
 * (#1117).
 *
 * The admin field-metadata read used {@link findFormBySlug} with the `"admin"`
 * audience, and the audience decided only whether a DRAFT was visible, not
 * whose: an operator in A was described B's unpublished form while the same
 * form by id answered 404. `Form.slug` is globally unique, so a slug always
 * names exactly one organisation's form; this is the id read's sibling.
 */
export function findFormBySlugForOrg(
  slug: string,
  organizationId: string,
  /** `"public"` sees PUBLISHED forms only, as {@link findFormBySlug}'s does. */
  audience: FormAudience = "admin",
): Promise<FormWithFields | null> {
  return prisma.form.findFirst({
    where: {
      slug,
      ...whereForOrg("own_org", organizationId),
      ...(audience === "public" ? { status: "PUBLISHED" as const } : {}),
    },
    include: formInclude,
  });
}

/**
 * Create a form in the organisation the administrator is acting as (#707).
 *
 * `organizationId` is a REQUIRED field of this signature and that is the point.
 * The column carries `@default("org_root")` in the schema, so a create that
 * simply omits it compiles, runs, and writes into root — the failure this
 * function used to have, spelled `organizationId: ROOT_ORGANIZATION_ID`, would
 * come straight back as an omission. Requiring it here makes the omission a
 * type error instead of a silent tenancy bug.
 *
 * `listFormsPage` has narrowed by the acting organisation since M33 T33.5b, so
 * before this the two halves disagreed: an administrator of a non-root
 * organisation created a form and it was invisible to them on the very next
 * request.
 */
export function createForm(
  data: FormScalarData & { slug: string; title: string; organizationId: string },
  assignments: AssignmentRow[],
): Promise<FormWithFields> {
  return prisma.form.create({
    data: {
      organizationId: data.organizationId,
      slug: data.slug,
      title: data.title,
      description: data.description ?? null,
      status: data.status ?? "DRAFT",
      ackSubject: data.ackSubject ?? null,
      ackHeadline: data.ackHeadline ?? null,
      ackBody: data.ackBody ?? null,
      honeypotKey: data.honeypotKey ?? null,
      notifyEmails: data.notifyEmails ?? [],
      fields: { create: toAssignmentWrite(assignments) },
    },
    include: formInclude,
  });
}

/**
 * Updates the form's scalar fields and, when `assignments` is provided,
 * atomically replaces the whole field set (delete-all + recreate) so the
 * order and membership exactly match what the admin sent. Passing
 * `undefined` for assignments leaves the existing field set untouched.
 */
export function updateForm(
  id: string,
  data: FormScalarData,
  assignments: AssignmentRow[] | undefined,
): Promise<FormWithFields> {
  return prisma.$transaction(async (tx) => {
    if (assignments !== undefined) {
      await tx.formField.deleteMany({ where: { formId: id } });
    }
    return tx.form.update({
      where: { id },
      data: {
        ...toScalarWrite(data),
        ...(assignments !== undefined
          ? { fields: { create: toAssignmentWrite(assignments) } }
          : {}),
      },
      include: formInclude,
    });
  });
}

/**
 * Deletes a form only while it has no submission (F-192).
 *
 * The form's row is locked first: a lead being written holds a share lock on
 * it, so this waits for that lead to commit, and the count that follows sees
 * it. A lead that starts after the lock waits for this transaction and then
 * fails on the missing form instead of being deleted by the cascade. Counting
 * and deleting without the lock left a window in which a lead that arrived
 * between the two went with the form.
 */
export function deleteFormIfEmpty(id: string): Promise<"deleted" | "has_submissions" | "gone"> {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM forms WHERE id = ${id} FOR UPDATE`;
    if (locked.length === 0) return "gone";
    if ((await countSubmissionsForForm(id, tx)) > 0) return "has_submissions";
    await tx.form.deleteMany({ where: { id } });
    return "deleted";
  });
}
