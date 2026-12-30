import type { Prisma } from "../../generated/prisma/client.js";
import { FALLBACK_LOCALE } from "../../i18n/locales.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { writeReasonParams } from "./reason-params.js";
import {
  createRulebook,
  findRulebookWithPublished,
  latestVersionNumber,
  listRulebooksPage,
  publishRulebookVersion,
  updateRulebookDraft,
} from "../../repositories/coupon/coupon-rulebook.repository.js";
import { createCouponsOnRulebook } from "../../repositories/coupon/coupon.repository.js";
import { evaluateCoupon } from "./engine.js";
import { findDivision } from "../../repositories/geo/division.repository.js";
import { descendantPrefix } from "../tree/materialized-path.js";
import { usesAudience } from "./rules/gates.js";
import { validateAudienceQuery } from "./audience.js";
import { findViewById } from "../../repositories/admin/saved-view.repository.js";
import { resolveAdminActors } from "../actor/actor.js";
import {
  couponRulesDetails,
  couponRulesSentence,
  couponRulesWords,
  findCouponRulesProblem,
} from "./registry.js";
import { toRulebookDTO, toRulebookVersionDTO } from "../../models/coupon/rulebook.mappers.js";
import { toCouponDTO } from "../../models/coupon/coupon.mappers.js";
import type { CouponDTO } from "../../models/coupon/coupon.types.js";
import type {
  CouponRulebookDTO,
  CouponRulebookPreviewDTO,
  CouponRulebookVersionDTO,
} from "../../models/coupon/rulebook.types.js";
import type { CouponContext, CouponLine, CouponRule } from "./types.js";

import { BadRequestError, ConflictError, NotFoundError } from "../../utils/app-error.js";
import { pageMeta } from "../../utils/pagination.js";
import { rulebookListContract } from "../../models/coupon/rulebook.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Draft, preview, publish (M55 T55.4c, #555).
 *
 * ## The three verbs, and why they are three
 *
 * A marketer could not change a running promotion without ending it: editing a
 * coupon's `rules` changed what every code was worth the instant it was saved,
 * including codes already in customers' hands and links already shared. There
 * was no way to see what a change would do, and no way back.
 *
 * So the promotion is split into a DRAFT that redeems nothing, a PREVIEW that
 * answers "what would this do", and a PUBLISH that makes a new immutable
 * version live in one act. Editing is `coupons.edit`; publishing is
 * `coupons.publish.create` — different amounts of trust, and the separation is
 * the point rather than a side effect.
 *
 * ## Publishing does not lock, and the loser is told
 *
 * Two operators publishing the same rulebook at once is not a race to be
 * serialised. Making the second wait and then succeed would publish a draft
 * they never read — their own decision applied to somebody else's text. The
 * unique index on `(rulebookId, version)` arbitrates instead: both compute the
 * same next number, one commits, and the other is refused **naming the version
 * that won**, which is a message an operator can act on.
 *
 * ## The preview cannot write, by construction
 *
 * It calls the pure engine over a context assembled entirely from the request:
 * the cart, the customer's supposed history, the redemption counts. Nothing is
 * looked up, so nothing can be recorded — "writes nothing" is a property of the
 * shape rather than a promise about the body of a function. It also previews an
 * INVALID draft rather than refusing one, because `coupon.unknown_rule` coming
 * back from the engine is how an operator finds out what publish would refuse.
 */

/**
 * A stored `Json` rule list, narrowed to what the engine takes.
 *
 * Shape-only, exactly as the mapper narrows it: a draft is allowed to be
 * invalid, and the engine's own answer for an unknown type is what the preview
 * is FOR. Anything that is not an array reads as no rules.
 */
function asRules(value: unknown): CouponRule[] {
  return Array.isArray(value) ? (value as CouponRule[]) : [];
}

export interface CreateRulebookBody {
  name: string;
  draftRules?: unknown[];
}

export interface UpdateRulebookBody {
  name?: string;
  draftRules?: unknown[];
  /** The saved view the audience is being authored from; `null` clears it. */
  audienceViewId?: string | null;
}

/** A cart the caller made up, in the shape the preview endpoint accepts. */
export interface PreviewRulebookBody {
  currency: string;
  lines: {
    productId?: string;
    unitPriceMinor: number;
    /** How many of it; one when left out. */
    quantity?: number;
    brandId?: string | null;
    collectionIds?: string[];
  }[];
  customer?: { isVip?: boolean; tags?: string[]; groupKey?: string } | null;
  hasPriorOrders?: boolean;
  globalRedemptions?: number;
  customerRedemptions?: number;
  rulebookRedemptions?: number;
  rulebookCustomerRedemptions?: number;
  /** Whether the hypothetical customer is inside the audience. */
  inAudience?: boolean;
  destinationCountry?: string | null;
  /** Where the hypothetical order is going, as a `Division.id` (M54 T54.7). */
  destinationDivisionId?: string | null;
  at?: string;
}

export async function listRulebooksForAdmin(query: ListQueryInput = {}, organizationId: string) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = rulebookListContract.resolve(query, dateContext);
  const { rows, total } = await listRulebooksPage({
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
    organizationId,
  });
  const actors = await publishersOf(rows);
  return { rulebooks: rows.map((row) => toRulebookDTO(row, actors)), ...pageMeta(total, page) };
}

/**
 * One rulebook, or a 404 that does not say whether it exists elsewhere.
 *
 * Every other entry point in this file goes through here, so the "missing and
 * somebody else's are the same answer" rule is stated once rather than four
 * times — and the publish path cannot be the one that forgot it.
 */
async function loadRulebook(id: string, organizationId: string) {
  const rulebook = await findRulebookWithPublished(id, organizationId);
  if (!rulebook) throw new NotFoundError({ messageKey: "coupon.rulebook_not_found" });
  return rulebook;
}

type LoadedRulebook = Awaited<ReturnType<typeof loadRulebook>>;

/** Who published these rulebooks' live versions, by name and in one query (#222). */
function publishersOf(rows: readonly Pick<LoadedRulebook, "publishedVersion">[]) {
  return resolveAdminActors(rows.map((row) => row.publishedVersion?.publishedByUserId));
}

async function describeRulebook(row: LoadedRulebook): Promise<CouponRulebookDTO> {
  return toRulebookDTO(row, await publishersOf([row]));
}

export async function getRulebookForAdmin(
  id: string,
  organizationId: string,
): Promise<CouponRulebookDTO> {
  return describeRulebook(await loadRulebook(id, organizationId));
}

export async function createRulebookForAdmin(
  body: CreateRulebookBody,
  organizationId: string,
): Promise<CouponRulebookDTO> {
  const rulebook = await createRulebook({
    organizationId,
    name: body.name.trim(),
    draftRules: (body.draftRules ?? []) as Prisma.InputJsonValue,
  });
  return toRulebookDTO(rulebook, new Map());
}

/**
 * Edit the draft. Deliberately does NOT validate (AC5).
 *
 * A draft is a document somebody is halfway through writing, and refusing to
 * save one because it names a rule type that does not exist yet would make the
 * feature useless for the case it exists for. The validation is at publish,
 * where an invalid rule stops being a note to self and starts being what a
 * customer's discount is computed from.
 */
export async function updateRulebookDraftForAdmin(
  id: string,
  body: UpdateRulebookBody,
  organizationId: string,
  actorId: string | null = null,
): Promise<CouponRulebookDTO> {
  if (body.audienceViewId) await assertOwnView(body.audienceViewId, actorId);
  await updateRulebookDraft(id, organizationId, {
    ...(body.name !== undefined ? { name: body.name.trim() } : {}),
    ...(body.draftRules !== undefined
      ? { draftRules: body.draftRules as Prisma.InputJsonValue }
      : {}),
    ...(body.audienceViewId !== undefined ? { draftAudienceViewId: body.audienceViewId } : {}),
  });
  return describeRulebook(await loadRulebook(id, organizationId));
}

/**
 * The operator's OWN saved view, or a 404 (T55.4e AC7).
 *
 * `resolveExportFilters` takes the same line and gives the reason: sharing a
 * view is sharing a way to LOOK at rows, which is not the same act as building
 * a promotion on them. A PRIVATE view still works here, because its author owns
 * it — which is the whole of what AC7 asks for, and is why `SavedViewScope`
 * needs no change.
 *
 * Missing and somebody else\u2019s give the same answer, for the reason every
 * other lookup in this file does.
 */
async function assertOwnView(viewId: string, actorId: string | null) {
  const view = await findViewById(viewId);
  if (!view || view.ownerId !== actorId) {
    throw new NotFoundError({ messageKey: "coupon.audience_view_not_found" });
  }
  return view;
}

export interface PublishResult {
  rulebook: CouponRulebookDTO;
  version: CouponRulebookVersionDTO;
}

export async function publishRulebookForAdmin(
  id: string,
  organizationId: string,
  actorId: string | null,
): Promise<PublishResult> {
  const rulebook = await loadRulebook(id, organizationId);

  // The gate the draft did not have. `details` says which setting of which rule
  // is wrong, by key and in the reader's language (#222); `reason` is the same
  // in one sentence, naming the rule by its place and its settings by their labels.
  const published = rulebook.publishedVersion?.rules;
  const invalid = findCouponRulesProblem(
    rulebook.draftRules,
    Array.isArray(published) ? published : [],
  );
  if (invalid) {
    throw new BadRequestError({
      message: invalid.message,
      messageKey: "coupon.rulebook_draft_invalid",
      terms: { reason: couponRulesSentence(invalid) },
      details: couponRulesDetails("draftRules", invalid),
      fieldWords: couponRulesWords("draftRules", invalid),
    });
  }

  // The audience is DEREFERENCED here and copied onto the version. After this
  // the view may be edited, deleted, or leave with its owner, and this
  // promotion is unchanged (AC2) — which is the whole of D-3.
  const frozen = await freezeAudience(rulebook.draftAudienceViewId);
  if (usesAudience(asRules(rulebook.draftRules)) && !frozen) {
    // A gate with nothing to compare against refuses everybody, so publishing
    // it would ship a promotion nobody can redeem and no error to explain it.
    throw new BadRequestError({ messageKey: "coupon.rulebook_audience_missing" });
  }

  try {
    const version = await publishRulebookVersion({
      rulebookId: id,
      organizationId,
      rules: rulebook.draftRules as Prisma.InputJsonValue,
      publishedByUserId: actorId,
      ...(frozen ? { audienceQuery: frozen } : {}),
    });
    return {
      rulebook: await describeRulebook(await loadRulebook(id, organizationId)),
      version: toRulebookVersionDTO(version, await resolveAdminActors([version.publishedByUserId])),
    };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // Somebody else took the number while this publish was computing it. The
    // number is READ BACK rather than assumed to be "ours plus one": the point
    // of naming it is that an operator can go and look at what beat them, and a
    // guessed number would send them to the wrong version.
    const taken = await latestVersionNumber(id, organizationId);
    throw new ConflictError({
      messageKey: "coupon.rulebook_version_taken",
      params: { version: taken },
    });
  }
}

export interface MintCodesBody {
  codes: string[];
  description?: string | null;
  isActive?: boolean;
}

/**
 * Mint several codes behind one promotion (T55.4d AC3).
 *
 * The rulebook is checked inside the same transaction that writes the codes, so
 * a rulebook deleted between the check and the write cannot leave codes behind
 * pointing at nothing — and a rulebook belonging to somebody else is a 404
 * before anything is written.
 */
export async function mintCodesForRulebook(
  id: string,
  body: MintCodesBody,
  organizationId: string,
): Promise<CouponDTO[]> {
  const created = await createCouponsOnRulebook({
    rulebookId: id,
    organizationId,
    codes: body.codes,
    description: body.description ?? null,
    ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
  });
  return created.map(toCouponDTO);
}

/**
 * The audience to freeze onto this version, or null when there is none.
 *
 * The query is validated HERE rather than when the draft was pointed at the
 * view, on the same rule as the rules themselves: a draft may be half-finished,
 * a published version may not. And a saved view can be edited after it was
 * chosen, so a check at authoring time would be a check of something else.
 *
 * Whose view it is was settled when the draft was pointed at it: only its owner
 * can do that. Asking again of whoever publishes meant a writer and a publisher
 * could not be two people, which is what the separate right is for (F-144).
 */
async function freezeAudience(viewId: string | null) {
  if (!viewId) return null;
  const view = await findViewById(viewId);
  if (!view) throw new NotFoundError({ messageKey: "coupon.audience_view_not_found" });
  const invalid = validateAudienceQuery(view.query);
  if (invalid) {
    throw new BadRequestError({
      messageKey: "coupon.rulebook_audience_invalid",
      params: { reason: invalid },
    });
  }
  return { name: view.name, query: view.query };
}

/** The id the engine sees for a hypothetical customer. Reaches no row. */
const PREVIEW_CUSTOMER_ID = "preview";

export async function previewRulebookForAdmin(
  id: string,
  body: PreviewRulebookBody,
  organizationId: string,
  locale: string = FALLBACK_LOCALE,
): Promise<CouponRulebookPreviewDTO> {
  const rulebook = await loadRulebook(id, organizationId);

  const lines: CouponLine[] = body.lines.map((line, index) => ({
    // A line the operator did not attach to a real product still needs an id,
    // because a scope rule filters BY product. A synthetic one matches nothing,
    // which is the honest answer for "some item at this price".
    productId: line.productId ?? `${PREVIEW_CUSTOMER_ID}-line-${index}`,
    unitPriceCents: line.unitPriceMinor * (line.quantity ?? 1),
    quantity: line.quantity ?? 1,
    brandId: line.brandId ?? null,
    collectionIds: line.collectionIds ?? [],
  }));

  // Resolved for the preview exactly as the cart resolves it: an id the tree
  // does not have leaves the path null, and the gate refuses.
  const previewDivision = body.destinationDivisionId
    ? await findDivision(body.destinationDivisionId)
    : null;

  const context: CouponContext = {
    now: body.at ? new Date(body.at) : new Date(),
    currency: body.currency.trim().toUpperCase(),
    destinationCountry: body.destinationCountry ?? null,
    destinationDivisionPath: previewDivision ? descendantPrefix(previewDivision) : null,
    lines,
    subtotalCents: lines.reduce((sum, line) => sum + line.unitPriceCents, 0),
    customer: body.customer
      ? {
          id: PREVIEW_CUSTOMER_ID,
          isVip: body.customer.isVip ?? false,
          tags: body.customer.tags ?? [],
          ...(body.customer.groupKey !== undefined ? { groupKey: body.customer.groupKey } : {}),
        }
      : null,
    hasPriorOrders: body.hasPriorOrders ?? false,
    couponGlobalRedemptions: body.globalRedemptions ?? 0,
    couponCustomerRedemptions: body.customerRedemptions ?? 0,
    // The campaign-wide counts are the same hypotheses one level out: an
    // operator asking "what happens at 480 of my 500" states the number, and
    // the preview never counts anything. They default to the per-code figures
    // rather than to null, because a preview refusing a campaign-wide cap it
    // simply did not count would be answering a question nobody asked.
    rulebookRedemptions: body.rulebookRedemptions ?? body.globalRedemptions ?? 0,
    rulebookCustomerRedemptions: body.rulebookCustomerRedemptions ?? body.customerRedemptions ?? 0,
    // Deliberately NOT defaulted to true. A preview of an audience-gated draft
    // comes back refused with `coupon.not_in_audience` until the operator says
    // otherwise, which is how they discover the draft gates on an audience at
    // all. Defaulting to true would show them a discount their audience may
    // never see.
    inAudience: body.inAudience ?? null,
  };

  // `isActive: true` because a rulebook has no active flag — whether a CODE is
  // live is the coupon's business, and previewing "what would this promotion
  // do" against a switched-off code would answer a question nobody asked.
  const result = evaluateCoupon({ isActive: true, rules: asRules(rulebook.draftRules) }, context);
  const reasonParams = await writeReasonParams(result.reasonParams, context.currency);

  return {
    eligible: result.eligible,
    ...(result.reasonKey !== undefined
      ? {
          reasonKey: result.reasonKey,
          // The sentence the basket shows for the same refusal, in the operator's language.
          reason: resolveMessage(result.reasonKey, locale, { params: reasonParams ?? {} }),
        }
      : {}),
    ...(reasonParams !== undefined ? { reasonParams } : {}),
    discountMinor: result.discountCents,
    freeShipping: result.freeShipping,
    giftProductIds: result.giftProductIds,
  };
}
