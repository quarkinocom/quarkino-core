import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../authz/scope.js";
import { speaksForTheInstance, type OrgReach } from "../authz/org-reach.js";
import { ADMIN_RESOURCES, type AdminResource } from "../admin/admin-resources.js";
import { NotFoundError } from "../../utils/app-error.js";

/**
 * Does the record a label is being stuck on exist, and may this caller reach it?
 *
 * 🔴 #1051. `PUT /admin/labels/{key}/on/{ownerType}/{ownerId}` never loaded the
 * owner. It checked that `ownerType` was a known admin resource and that the
 * actor held that resource's capability, and then wrote the assignment row —
 * `ownerId` was a free string that nothing validated. Two consequences, both
 * measured: a label stuck to an id that never existed (permanent, because
 * `LabelAssignment` cannot carry a foreign key to a polymorphic owner, so
 * nothing ever cleans it up), and a label stuck to another organisation's
 * record.
 *
 * `assertResourceAllowed` is a check on the resource TYPE, not on the row. The
 * scoped-tables registry classifies `LabelAssignment` as global on the reason
 * that "every write reaches it through the owner, whose own capability check
 * runs first" — a description of a mechanism that was never written. This file
 * is that mechanism.
 *
 * ## Why a table rather than a call into each resource's service
 *
 * The label surface is polymorphic over thirteen resources whose detail
 * endpoints live in eight services with eight different signatures, and several
 * of them do more than resolve a row — they load a thread, a timeline, a set of
 * documents. What is needed here is one bit: is this id reachable. A table of
 * thirteen one-line predicates is readable in one screen, and its completeness
 * is checkable by the compiler, which is the property that matters: a new admin
 * resource cannot be added without deciding what a label on it means.
 *
 * ## Where the narrowing does NOT apply
 *
 * Four of the thirteen are declared instance-wide in `scoped-tables.ts`, and
 * for those the existence check is the whole check. Narrowing them here would
 * contradict the declaration rather than enforce it, so each says which
 * declaration it is deferring to.
 */
type OwnerLookup = (ownerId: string, reach: OrgReach) => Promise<boolean>;

const found = async (row: Promise<{ id: string } | null>): Promise<boolean> => (await row) !== null;

const OWNER_EXISTS = {
  // --- organisation-scoped: the id must be reachable from where the caller is
  entries: (id, reach) =>
    found(
      prisma.entry.findFirst({
        where: { id, ...whereForOrg(reach.orgScope, reach.organizationId) },
        select: { id: true },
      }),
    ),
  orders: (id, reach) =>
    found(
      prisma.order.findFirst({
        where: { id, ...whereForOrg(reach.orgScope, reach.organizationId) },
        select: { id: true },
      }),
    ),
  submissions: (id, reach) =>
    found(
      prisma.formSubmission.findFirst({
        where: { id, ...whereForOrg(reach.orgScope, reach.organizationId) },
        select: { id: true },
      }),
    ),
  coupons: (id, reach) =>
    found(
      prisma.coupon.findFirst({
        where: { id, ...whereForOrg(reach.orgScope, reach.organizationId) },
        select: { id: true },
      }),
    ),
  media: (id, reach) =>
    found(
      prisma.asset.findFirst({
        where: { id, ...whereForOrg(reach.orgScope, reach.organizationId) },
        select: { id: true },
      }),
    ),
  forms: (id, reach) =>
    found(
      prisma.form.findFirst({
        where: { id, ...whereForOrg(reach.orgScope, reach.organizationId) },
        select: { id: true },
      }),
    ),
  cases: (id, reach) =>
    found(
      prisma.case.findFirst({
        where: { id, ...whereForOrg(reach.orgScope, reach.organizationId) },
        select: { id: true },
      }),
    ),
  ugc: (id, reach) =>
    found(
      prisma.ugcPost.findFirst({
        where: { id, ...whereForOrg(reach.orgScope, reach.organizationId) },
        select: { id: true },
      }),
    ),
  // `CaseDocument` is `scoped("Case")` — it has no organisation column of its
  // own and reaches one through its case. `caseId` is NULLABLE, so a document
  // attached to no case reaches no organisation, and this refuses it: there is
  // no organisation to compare against, and a label is not the surface on which
  // to invent one.
  case_documents: (id, reach) =>
    found(
      prisma.caseDocument.findFirst({
        where: { id, case: { ...whereForOrg(reach.orgScope, reach.organizationId) } },
        select: { id: true },
      }),
    ),

  // --- instance-wide by declaration: existence is the whole check
  //
  // `User` — "a person, not a tenant's record. T33.4a kept people and companies
  // in separate tables precisely so neither is the other's identity."
  // So a mark on one is the instance's too: every organisation's operators would
  // read it, and writing it would say whether the account exists.
  users: (id, reach) =>
    speaksForTheInstance(reach)
      ? found(prisma.user.findUnique({ where: { id }, select: { id: true } }))
      : Promise.resolve(false),
  // `Taxonomy` — "a shared classification. Entries are scoped, the vocabulary
  // they are filed under is not."
  taxonomies: (id) => found(prisma.taxonomy.findUnique({ where: { id }, select: { id: true } })),
  // `SpecForm` — "a spec TEMPLATE — the model, not the values."
  specs: (id) => found(prisma.specForm.findUnique({ where: { id }, select: { id: true } })),
  // `PublicProfile` — "one public identity per person, whichever organisation
  // they posted under." The same declaration #957 decided the profile
  // moderation question on: a profile is judged by the instance, not a tenant.
  public_profiles: (id) =>
    found(prisma.publicProfile.findUnique({ where: { id }, select: { id: true } })),
} as const satisfies Record<AdminResource, OwnerLookup>;

/**
 * 🔒 404, never 403, and never a distinct answer for the two cases.
 *
 * For a record the caller cannot reach, its EXISTENCE is the secret — the same
 * ruling the coupon, entry and order by-id reads already make. A 403 for a
 * foreign row and a 404 for a missing one would turn this endpoint into a
 * membership oracle over every id in the instance, which is worse than the mark
 * it was going to write.
 */
export async function assertOwnerReachable(
  ownerType: AdminResource,
  ownerId: string,
  reach: OrgReach,
): Promise<void> {
  if (!(await OWNER_EXISTS[ownerType](ownerId, reach))) {
    throw new NotFoundError({
      messageKey: "label.owner_not_found",
      params: { ownerType, ownerId },
    });
  }
}

/** Re-exported so the registry test can assert the two lists are the same. */
export const LABEL_OWNER_TYPES = Object.keys(OWNER_EXISTS) as AdminResource[];
export const ADMIN_RESOURCE_KEYS = Object.keys(ADMIN_RESOURCES) as AdminResource[];
