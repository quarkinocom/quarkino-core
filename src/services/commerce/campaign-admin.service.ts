import { priceListNames } from "../../repositories/commerce/customer-group.repository.js";
import {
  createCampaign,
  deleteCampaign,
  findCampaignById,
  updateCampaign,
  listCampaignsPage,
} from "../../repositories/catalog/campaign.repository.js";
import { findCurrency } from "../currency/currency.service.js";
import { resolveSaleRules, saleTypeKeys } from "./sale-rules/resolve.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { isRecordNotFound } from "../../database/record-not-found.js";
import { campaignActiveAt, campaignPercent, type ResolvedCampaign } from "../catalog/campaign.js";
import type { CampaignDiscountKind, CampaignScope } from "../../generated/prisma/enums.js";
import { pageMeta } from "../../utils/pagination.js";
import { patchedValue } from "../../utils/patch.js";
import { campaignListContract } from "../../models/commerce/campaign.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { listDateContext } from "../settings/report-settings.js";
import {
  resolveRecordNames,
  type NameReader,
  type NamedRecordType,
  type RecordRef,
} from "../../modules/content/public/record-names.js";

/**
 * Administering campaigns (M29 T29.11).
 *
 * The guard that matters most is the discount ceiling: a mistyped `9500`
 * (95%) is refused at write time against the type's own
 * `campaigns_max_discount_percent` rule, rather than discovered by a customer
 * paying €6 for a €1,200 bag. The scope guard is the second: a targeted
 * campaign with no targets would silently apply to nothing.
 */

const KEY_RE = /^[a-z0-9][a-z0-9_-]*$/;
const SCOPES_NEEDING_TARGETS: CampaignScope[] = ["CONTENT_TYPE", "TERM", "ENTRY", "PRICE_LIST"];

export interface CampaignBody {
  key: string;
  name: string;
  discountKind: CampaignDiscountKind;
  value: number;
  currencyCode?: string | null;
  scope?: CampaignScope;
  targets?: string[];
  startsAt?: string | null;
  endsAt?: string | null;
  priority?: number;
  stackable?: boolean;
  isActive?: boolean;
  badgeLabel?: string | null;
}

export interface CampaignDTO {
  id: string;
  key: string;
  name: string;
  discountKind: CampaignDiscountKind;
  value: number;
  /** The same value as a human percentage, for a PERCENT campaign. */
  percent: number | null;
  currencyCode: string | null;
  scope: CampaignScope;
  targets: string[];
  startsAt: string | null;
  endsAt: string | null;
  priority: number;
  stackable: boolean;
  isActive: boolean;
  badgeLabel: string | null;
  /** Whether it is in force right now — what the admin list actually wants. */
  active: boolean;
}

type Row = Parameters<typeof toDTO>[0];

/** A campaign as staff read it: the same, with its targets named (#222). */
export interface NamedCampaignDTO extends CampaignDTO {
  /** One for each of `targets`, in their order; null for one the reader is not shown. */
  targetNames: { id: string; name: string | null }[];
}

/** What `targets` holds the ids of, per scope. A price list is commerce's own, and named here. */
const TARGET_TYPE: Partial<Record<CampaignScope, NamedRecordType>> = {
  CONTENT_TYPE: "content_type",
  TERM: "term",
  ENTRY: "entry",
};

/** Name the targets of a page of campaigns, in one query a type. */
export async function withTargetNames(
  campaigns: readonly CampaignDTO[],
  access: NameReader,
): Promise<NamedCampaignDTO[]> {
  const refsOf = (campaign: CampaignDTO): RecordRef[] => {
    const type = TARGET_TYPE[campaign.scope];
    return type ? campaign.targets.map((id) => ({ type, id })) : [];
  };
  const [nameOf, priceLists] = await Promise.all([
    resolveRecordNames(campaigns.flatMap(refsOf), access),
    priceListNames(
      campaigns.flatMap((campaign) => (campaign.scope === "PRICE_LIST" ? campaign.targets : [])),
    ),
  ]);
  return campaigns.map((campaign) => ({
    ...campaign,
    targetNames:
      campaign.scope === "PRICE_LIST"
        ? campaign.targets.map((id) => ({ id, name: priceLists.get(id) ?? null }))
        : refsOf(campaign).map((ref) => ({ id: ref.id, name: nameOf(ref) })),
  }));
}

function toDTO(row: {
  id: string;
  key: string;
  name: string;
  discountKind: CampaignDiscountKind;
  value: number;
  currencyCode: string | null;
  scope: CampaignScope;
  targets: string[];
  startsAt: Date | null;
  endsAt: Date | null;
  priority: number;
  stackable: boolean;
  isActive: boolean;
  badgeLabel: string | null;
}): CampaignDTO {
  const resolved = row as unknown as ResolvedCampaign;
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    discountKind: row.discountKind,
    value: row.value,
    percent: campaignPercent(resolved),
    currencyCode: row.currencyCode,
    scope: row.scope,
    targets: row.targets,
    startsAt: row.startsAt?.toISOString() ?? null,
    endsAt: row.endsAt?.toISOString() ?? null,
    priority: row.priority,
    stackable: row.stackable,
    isActive: row.isActive,
    badgeLabel: row.badgeLabel,
    active: row.isActive && campaignActiveAt(resolved, new Date()),
  };
}

function parseDate(value: string | null | undefined, field: string): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()))
    throw new ValidationError({ [field]: "campaign.invalid_date" });
  return parsed;
}

/**
 * The rules of every type a campaign can reach (F-210). They are set per type,
 * so a campaign on two types answers to both; one on terms, on a price list or
 * on everything can reach any type that sells. A campaign that reaches no type
 * with rules of its own has the panel's defaults.
 */
async function rulesInReach(scope: CampaignScope, targets: string[]) {
  const typeKeys =
    scope === "CONTENT_TYPE"
      ? targets
      : await saleTypeKeys(scope === "ENTRY" ? { entryIds: targets } : undefined);
  if (typeKeys.length === 0) return [(await resolveSaleRules()).values];
  return Promise.all(typeKeys.map(async (key) => (await resolveSaleRules(key)).values));
}

/** The lowest ceiling among the types it reaches, as basis points. */
async function maxDiscountBasisPoints(scope: CampaignScope, targets: string[]): Promise<number> {
  const percents = (await rulesInReach(scope, targets)).map((values) =>
    typeof values.campaigns_max_discount_percent === "number"
      ? values.campaigns_max_discount_percent
      : 90,
  );
  return Math.round(Math.min(...percents) * 100);
}

/** Whether a campaign that does not say stacks: only when every type it reaches says so. */
async function stackableByDefault(scope: CampaignScope, targets: string[]): Promise<boolean> {
  return (await rulesInReach(scope, targets)).every(
    (values) => values.campaigns_stackable_default === true,
  );
}

async function validate(body: Partial<CampaignBody>, existing?: Row): Promise<void> {
  const kind = body.discountKind ?? existing?.discountKind;
  const value = body.value ?? existing?.value ?? 0;
  if (value < 0) throw new ValidationError({ value: "campaign.value_negative" });

  // Judged again only when what it is judged by was sent: a campaign over a
  // ceiling that was lowered since can still be renamed, ended or switched off.
  const sized =
    !existing ||
    body.value !== undefined ||
    body.discountKind !== undefined ||
    body.scope !== undefined ||
    body.targets !== undefined;
  const scope = body.scope ?? existing?.scope ?? "ALL";
  const targets = body.targets ?? existing?.targets ?? [];
  if (kind === "PERCENT") {
    const max = sized ? await maxDiscountBasisPoints(scope, targets) : Infinity;
    if (value > max) {
      throw new ValidationError(
        { value: "campaign.percent_too_high" },
        { messageKey: "campaign.percent_too_high", params: { max: max / 100 } },
      );
    }
  } else {
    // The same `??`, and the cost here is the opposite way round (#831):
    // `{ currencyCode: null }` on a FIXED campaign passed this guard on the
    // STORED currency and the write then cleared it, leaving a campaign whose
    // `discountKind` needs a currency and has none. Nothing refused it and
    // nothing said so — `campaignMatches` compares `campaign.currencyCode` to
    // the cart's currency, so a null one never matches and the sale silently
    // applies to nothing while the admin list still reads `active: true`.
    const currencyCode = patchedValue(body.currencyCode, existing?.currencyCode ?? null);
    if (!currencyCode) throw new ValidationError({ currencyCode: "campaign.currency_required" });
    // 🔴 `getCurrency` used to stand here, and it throws `NotFoundError` (#859).
    // Every other refusal in this function is a 422 naming its field; this one
    // left the family and answered 404 with no `details.fields`, so the panel
    // had nothing to mark and an operator read "not found" about a create. The
    // line above it was already right, which is what makes the pair worth
    // looking at: the helper decided the status, not the validator.
    if (!(await findCurrency(currencyCode))) {
      throw new ValidationError({ currencyCode: "campaign.currency_unknown" });
    }
  }
  // A per-cent campaign needs no currency, but one that names it is looked up like any other: an
  // unknown code was stored, and the price list that read it later failed (F-483).
  if (kind === "PERCENT" && body.currencyCode) {
    if (!(await findCurrency(body.currencyCode))) {
      throw new ValidationError({ currencyCode: "campaign.currency_unknown" });
    }
  }

  if (SCOPES_NEEDING_TARGETS.includes(scope) && targets.length === 0) {
    throw new ValidationError({ targets: "campaign.targets_required" });
  }

  // 🔴 An explicit `null` is the caller asking to CLEAR, and `??` reads it as
  // "the caller said nothing" (#831). The window was then checked against a
  // start date the write path was about to remove, so clearing the start and
  // pulling the end earlier in one request was refused — naming `endsAt`, for a
  // constraint the same request had removed. The write path below already
  // distinguished the two (`startsAt === undefined ? {} : { startsAt }`), so the
  // write and its validation disagreed about what `null` means.
  const startsAt = patchedValue(parseDate(body.startsAt, "startsAt"), existing?.startsAt ?? null);
  const endsAt = patchedValue(parseDate(body.endsAt, "endsAt"), existing?.endsAt ?? null);
  if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) {
    throw new ValidationError({ endsAt: "campaign.window_inverted" });
  }
}

export async function listCampaignsForAdmin(query: ListQueryInput, access: NameReader) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = campaignListContract.resolve(query, dateContext);
  const { rows, total } = await listCampaignsPage({
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return {
    campaigns: await withTargetNames(rows.map(toDTO), access),
    ...pageMeta(total, page),
  };
}

/** One campaign, as the list shows it (#129): a link to a sale always opens. */
export async function getCampaignForAdmin(
  id: string,
  access: NameReader,
): Promise<NamedCampaignDTO> {
  const row = await findCampaignById(id);
  if (!row) throw new NotFoundError({ messageKey: "campaign.not_found" });
  const [campaign] = await withTargetNames([toDTO(row)], access);
  return campaign!;
}

export async function createCampaignForAdmin(body: CampaignBody): Promise<CampaignDTO> {
  const key = body.key.trim().toLowerCase();
  if (!KEY_RE.test(key)) throw new ValidationError({ key: "campaign.invalid_key" });
  await validate(body);

  // 🔴 THE INDEX DECIDES, NOT A PRE-CHECK (#842).
  //
  // A `findCampaignByKey` read used to stand above, and it answered 409
  // correctly for a caller who was simply second and wrongly for a caller who
  // lost a race: both read "free", both wrote, and the loser's P2002 escaped
  // the handler as a 500. The sibling `createCouponForAdmin` has always been
  // written this way and was #842's positive control; this is now the same
  // shape, so the two cannot drift again.
  try {
    return toDTO(
      await createCampaign({
        key,
        name: body.name,
        discountKind: body.discountKind,
        value: body.value,
        currencyCode: body.currencyCode?.toUpperCase() ?? null,
        ...(body.scope ? { scope: body.scope } : {}),
        ...(body.targets ? { targets: body.targets } : {}),
        startsAt: parseDate(body.startsAt, "startsAt") ?? null,
        endsAt: parseDate(body.endsAt, "endsAt") ?? null,
        ...(body.priority === undefined ? {} : { priority: body.priority }),
        stackable:
          body.stackable ?? (await stackableByDefault(body.scope ?? "ALL", body.targets ?? [])),
        ...(body.isActive === undefined ? {} : { isActive: body.isActive }),
        badgeLabel: body.badgeLabel ?? null,
      }),
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "campaign.exists", params: { key } });
    }
    throw error;
  }
}

export async function updateCampaignForAdmin(
  id: string,
  body: Partial<CampaignBody>,
): Promise<{ before: CampaignDTO; after: CampaignDTO }> {
  const existing = await findCampaignById(id);
  if (!existing) throw new NotFoundError({ messageKey: "campaign.not_found" });
  await validate(body, existing);

  const startsAt = parseDate(body.startsAt, "startsAt");
  const endsAt = parseDate(body.endsAt, "endsAt");
  // 🔴 The read above STAYS, and this is the case that shows the two halves of
  // #842 are different repairs. `before` is returned for the audit entry, so it
  // cannot be folded into the write the way the delete's pre-check was. What is
  // missing is only the write's own refusal: a campaign deleted between the
  // read and this line throws `P2025`, which escapes as a 500 where the route
  // documents 404.
  const after = await updateCampaignOrThrow(id, {
    ...(body.name === undefined ? {} : { name: body.name }),
    ...(body.discountKind === undefined ? {} : { discountKind: body.discountKind }),
    ...(body.value === undefined ? {} : { value: body.value }),
    ...(body.currencyCode === undefined
      ? {}
      : { currencyCode: body.currencyCode?.toUpperCase() ?? null }),
    ...(body.scope === undefined ? {} : { scope: body.scope }),
    ...(body.targets === undefined ? {} : { targets: body.targets }),
    ...(startsAt === undefined ? {} : { startsAt }),
    ...(endsAt === undefined ? {} : { endsAt }),
    ...(body.priority === undefined ? {} : { priority: body.priority }),
    ...(body.stackable === undefined ? {} : { stackable: body.stackable }),
    ...(body.isActive === undefined ? {} : { isActive: body.isActive }),
    ...(body.badgeLabel === undefined ? {} : { badgeLabel: body.badgeLabel }),
  });
  // Both sides are returned so the audit entry can record what changed —
  // a sale's terms are the kind of thing someone asks about months later.
  return { before: toDTO(existing), after: toDTO(after) };
}

/** The update, with the vanished-row refusal turned into the documented 404. */
async function updateCampaignOrThrow(id: string, data: Parameters<typeof updateCampaign>[1]) {
  try {
    return await updateCampaign(id, data);
  } catch (error) {
    if (isRecordNotFound(error)) throw new NotFoundError({ messageKey: "campaign.not_found" });
    throw error;
  }
}

export async function deleteCampaignForAdmin(id: string): Promise<void> {
  // One statement (#842) — see `deleteCouponForAdmin` for the shape this
  // replaces and why the pre-check disappears rather than moving into a catch.
  if (!(await deleteCampaign(id))) {
    throw new NotFoundError({ messageKey: "campaign.not_found" });
  }
}
