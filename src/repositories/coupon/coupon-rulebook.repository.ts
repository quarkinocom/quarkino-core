import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../../services/authz/scope.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * Rulebooks and their published versions (M55 T55.4a, #555, #687).
 *
 * ## Two invariants live here rather than in the schema
 *
 * **A coupon and its rulebook belong to the same organisation.** A foreign key
 * cannot say "the same value as that other column", so it is enforced on every
 * path that sets `rulebookId` and asserted with a cross-organisation attempt.
 * Getting it wrong would let one shop's promotion decide another shop's prices,
 * which is a money leak the organisation narrowing everywhere else would not
 * catch — both rows are legitimately visible to their own owners.
 *
 * **A published version is immutable.** Nothing updates its `rules`, and the
 * refusal names the version rather than saying "forbidden": an order placed
 * under version 1 must still be explainable by reading version 1, and a version
 * that could be edited would be a freeze in name only — exactly the defect
 * #687 records.
 */

/**
 * What a rulebook is read with: the live version, and the question of the view
 * the draft's audience comes from, so the two can be compared (#222).
 */
const withPublishedAndDraft = {
  publishedVersion: true,
  draftAudienceView: { select: { query: true } },
} as const;

export interface CreateRulebookInput {
  organizationId: string;
  name: string;
  draftRules?: Prisma.InputJsonValue;
}

export function createRulebook(
  input: CreateRulebookInput,
  client: Prisma.TransactionClient = prisma,
) {
  return client.couponRulebook.create({
    data: {
      organizationId: input.organizationId,
      name: input.name,
      draftRules: input.draftRules ?? [],
    },
  });
}

/**
 * One rulebook, within the acting organisation.
 *
 * Narrowed even though the id is unique, for the reason `findCouponById` is:
 * a caller must not learn another organisation's rulebook exists by getting a
 * different answer for a real id than for a made-up one.
 */
export function findRulebookById(id: string, organizationId: string) {
  return prisma.couponRulebook.findFirst({
    where: { id, ...whereForOrg("own_org", organizationId) },
  });
}

/**
 * Refuse a rulebook that belongs to somebody else.
 *
 * Returns nothing on success, so a caller cannot accidentally use the return
 * value as the check. A missing rulebook and one in another organisation give
 * the SAME answer — 404 — because distinguishing them would confirm that an id
 * exists somewhere, which is the leak the narrowing above exists to prevent.
 */
export async function assertRulebookInOrganization(
  rulebookId: string,
  organizationId: string,
  client: Prisma.TransactionClient = prisma,
): Promise<void> {
  const found = await client.couponRulebook.findFirst({
    // Through the shared helper rather than a hand-written `organizationId:`,
    // so this narrowing is the SAME narrowing every other scoped read uses. Two
    // spellings of one predicate is two things to keep in step.
    where: { id: rulebookId, ...whereForOrg("own_org", organizationId) },
    select: { id: true },
  });
  if (!found) {
    throw new NotFoundError({ messageKey: "coupon.rulebook_not_found" });
  }
}

/**
 * One page of rulebooks, narrowed, with a total narrowed the same way.
 *
 * The filter and the count share one `where` fragment for the reason
 * `listCouponsPage` does: a narrowed page beside an unnarrowed total is the
 * leak #531 fixed for settings — the rows look right and the number gives away
 * how many exist elsewhere.
 */
export async function listRulebooksPage({
  skip,
  take,
  filter,
  orderBy,
  organizationId,
}: {
  skip: number;
  take: number;
  filter?: Prisma.CouponRulebookWhereInput;
  orderBy?: Prisma.CouponRulebookOrderByWithRelationInput[];
  organizationId: string;
}) {
  const where = { ...(filter ?? {}), ...whereForOrg("own_org", organizationId) };
  const [rows, total] = await prisma.$transaction([
    prisma.couponRulebook.findMany({
      where,
      orderBy: orderBy ?? { createdAt: "desc" },
      skip,
      take,
      include: withPublishedAndDraft,
    }),
    prisma.couponRulebook.count({ where }),
  ]);
  return { rows, total };
}

/** A rulebook with the version its codes evaluate against, and the view its draft audience is written from. */
export function findRulebookWithPublished(id: string, organizationId: string) {
  return prisma.couponRulebook.findFirst({
    where: { id, ...whereForOrg("own_org", organizationId) },
    include: withPublishedAndDraft,
  });
}

export interface UpdateRulebookData {
  name?: string;
  draftRules?: Prisma.InputJsonValue;
}

/**
 * Edit the DRAFT, and nothing a redemption reads (T55.4c AC1).
 *
 * `updateMany` with the scope predicate rather than `update` by id: an
 * `update` takes a unique `where` and cannot carry the narrowing, so the
 * organisation check would have to live in whichever caller remembered it.
 * `count === 0` is the same answer a missing rulebook gives, which is the
 * indistinguishability `assertRulebookInOrganization` exists to keep.
 */
export async function updateRulebookDraft(
  id: string,
  organizationId: string,
  data: UpdateRulebookData,
): Promise<void> {
  const { count } = await prisma.couponRulebook.updateMany({
    where: { id, ...whereForOrg("own_org", organizationId) },
    data,
  });
  if (count === 0) throw new NotFoundError({ messageKey: "coupon.rulebook_not_found" });
}

export interface CreateVersionInput {
  rulebookId: string;
  organizationId: string;
  rules: Prisma.InputJsonValue;
  audienceQuery?: Prisma.InputJsonValue | null;
  publishedByUserId?: string | null;
}

/**
 * Append the next version of a rulebook.
 *
 * The number is derived from the highest existing one and the unique index on
 * `(rulebookId, version)` is what makes that safe: two concurrent publishes
 * both compute the same next number, and exactly one of them commits.
 */
/**
 * The highest version number this rulebook has, or 0 before the first publish.
 *
 * Shared by the writer that computes the next number and by the refusal that
 * names the version a losing publish lost to (T55.4c AC3). Two spellings of
 * "which number are we on" would be two answers the moment either changed, and
 * the refusal's whole value is that the number in it is the real one.
 */
export async function latestVersionNumber(
  rulebookId: string,
  organizationId: string,
  client: Prisma.TransactionClient = prisma,
): Promise<number> {
  const latest = await client.couponRulebookVersion.findFirst({
    where: { rulebookId, ...whereForOrg("own_org", organizationId) },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  return latest?.version ?? 0;
}

export async function createRulebookVersion(
  input: CreateVersionInput,
  client: Prisma.TransactionClient = prisma,
) {
  const latest = await latestVersionNumber(input.rulebookId, input.organizationId, client);
  return client.couponRulebookVersion.create({
    data: {
      organizationId: input.organizationId,
      rulebookId: input.rulebookId,
      version: latest + 1,
      rules: input.rules,
      audienceQuery: input.audienceQuery ?? undefined,
      publishedByUserId: input.publishedByUserId ?? null,
    },
  });
}

/**
 * Append a version and make it the live one — in ONE transaction (T55.4c AC2).
 *
 * The two writes are one act. A version row that exists without the pointer
 * having moved is a promotion an operator believes is live and no code
 * evaluates against; a pointer moved to a version that failed to insert is a
 * foreign key violation at best and another organisation's rules at worst. So
 * neither is allowed to happen alone, and the test for this asserts the
 * SPECIFIC rows after a forced failure rather than counting them.
 *
 * **No row lock, deliberately.** Locking the rulebook would make the second
 * publisher wait and then succeed, producing two versions from one operator's
 * decision and one operator's reading of the draft — the second publishing a
 * draft they never saw. The unique index on `(rulebookId, version)` is the
 * arbiter instead: both compute the same next number, exactly one commits, and
 * the loser is told which version it lost to. That is a refusal an operator can
 * act on; a silent second publish is not.
 */
export async function publishRulebookVersion(input: CreateVersionInput) {
  return prisma.$transaction(async (tx) => {
    const version = await createRulebookVersion(input, tx);
    // Narrowed, and `updateMany` rather than `update` for the reason
    // `updateRulebookDraft` gives: the pointer swap is the act that makes rules
    // live, and it must not be reachable for a rulebook the caller cannot see
    // even if the version insert somehow was.
    const { count } = await tx.couponRulebook.updateMany({
      where: { id: input.rulebookId, ...whereForOrg("own_org", input.organizationId) },
      data: { publishedVersionId: version.id },
    });
    if (count === 0) throw new NotFoundError({ messageKey: "coupon.rulebook_not_found" });
    return version;
  });
}

/**
 * The refusal that makes a version immutable (T55.4a AC10).
 *
 * There is deliberately no `updateRulebookVersion` for this to be the safe
 * branch of — this function exists so that the refusal has a name and a test,
 * and so that anybody reaching for "just edit the version" finds a paragraph
 * rather than an absence.
 */
export function updateRulebookVersionRules(versionId: string): never {
  throw new ConflictError({
    messageKey: "coupon.rulebook_version_immutable",
    params: { version: versionId },
  });
}

/**
 * The version a code backed by this rulebook currently evaluates against.
 *
 * `findFirst` with the scope predicate, never `findUnique` by a bare id. The
 * rulebook id always arrives from somewhere that already checked it — the
 * coupon row, a validated request — and that provenance is carried by nothing:
 * not the type, not the call, not any test. A read that inherits its safety
 * from its caller is safe until somebody adds a second caller, and `findFirst`
 * returns null where `findUnique` hands back another organisation's rules.
 */
export async function findPublishedVersion(
  rulebookId: string,
  organizationId: string,
  client: Prisma.TransactionClient = prisma,
) {
  const row = await client.couponRulebook.findFirst({
    where: { id: rulebookId, ...whereForOrg("own_org", organizationId) },
    select: { publishedVersion: true },
  });
  return row?.publishedVersion ?? null;
}

/**
 * One published version, narrowed — the read the whole freeze rests on.
 *
 * `findFirst` with the scope predicate for the reason `findPublishedVersion`
 * gives: the id arrives from a `cart_coupons` or `order_coupons` row, and the
 * fact that the row was reachable says nothing about whether THIS version is.
 */
export function findRulebookVersionById(
  versionId: string,
  organizationId: string,
  client: Prisma.TransactionClient = prisma,
) {
  return client.couponRulebookVersion.findFirst({
    where: { id: versionId, ...whereForOrg("own_org", organizationId) },
  });
}
