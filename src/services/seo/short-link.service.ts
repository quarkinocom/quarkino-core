import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import type { CapabilitySet } from "../authz/capabilities.js";
import { whereForOrg, type OrgScope } from "../authz/scope.js";
import { defineOrganizationDeleteStep } from "../organization/delete-steps.js";
import { pageMeta } from "../../utils/pagination.js";
import { shortLinkListContract } from "../../models/seo/short-link.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { resolveAdminActors } from "../actor/actor.js";
import { allowedRedirectHosts } from "./redirect.service.js";
import { RedirectTargetError, validateRedirectTarget } from "./redirect-target.js";
import { qrSvgFor, shortLinkPublicUrl, type QrOptions } from "./short-link-qr.js";
import {
  escapeLikePattern,
  generateShortLinkKey,
  isReservedKey,
  MANUAL_KEY_PATTERN,
  MAX_KEY_LENGTH,
  MIN_MANUAL_KEY_LENGTH,
  PRIVATE_KEY_LENGTH,
  type TargetVisibility,
} from "./short-link-key.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Short links (M47 T47.2a).
 *
 * A tidy, measurable link that survives what it points at being renamed. Three
 * decisions carry the design, and all three come from what the precedent got
 * wrong:
 *
 * **The target is a RECORD or an allow-listed URL, never a free string.** The
 * precedent's `forwarder_links` was URL-only and later gained `model_name` /
 * `model_id` — the shape arriving at its answer the slow way, because a short
 * link to a page has to survive that page's slug changing and a stored URL does
 * not.
 *
 * **The URL case reuses `validateRedirectTarget`.** A short link is a redirect
 * with another name and exactly the same abuse profile. If it needed its own
 * validation, the constraint would have been implemented twice — which is why
 * `short-links.test.ts` drives the SAME evasion corpus as the redirect tests
 * rather than a corpus of its own.
 *
 * **The key's entropy follows the target's visibility.** See
 * `short-link-key.ts`; it is the one thing short links get wrong in the wild.
 */

export interface ShortLinkActor extends ShortLinkReach {
  id: string;
  capabilities: CapabilitySet;
}

export interface ShortLinkInput {
  /** Omit to have one generated at the right length for the target. */
  key?: string;
  targetType?: "URL" | "ENTRY";
  targetUrl?: string | null;
  targetEntryId?: string | null;
  expiresAt?: string | Date | null;
  enabled?: boolean;
  note?: string | null;
}

/**
 * Decide how guessable a key may be.
 *
 * A URL target is public by construction — it is an allow-listed host or a path
 * on this site, and neither is a secret. An ENTRY target is public only while
 * the entry is actually published; a draft is exactly the case a short key
 * would leak.
 */
function visibilityOf(targetType: "URL" | "ENTRY", entryStatus: string | null): TargetVisibility {
  if (targetType === "URL") return "public";
  // An entry whose status we do not have is treated as private. Failing towards
  // the longer key costs seven characters; failing the other way is the leak.
  //
  // Pure, and handed the status the existence check already read: querying
  // again here would be a SECOND read of a scoped model, at a width that could
  // drift from the first one's.
  return entryStatus === "PUBLISHED" ? "public" : "private";
}

/** Validate an operator-chosen key, or mint one. */
async function resolveKey(
  input: ShortLinkInput,
  visibility: TargetVisibility,
  /** The organisation the link is for — the only one a retired key may return to. */
  organizationId: string,
  /** The words the answering app's routes take at the root, which a chosen key may not (#1380). */
  routeSegments: ReadonlySet<string>,
): Promise<{ key: string; isManual: boolean; reclaims: boolean }> {
  if (input.key === undefined || input.key === null || input.key === "") {
    // Generated. A collision is astronomically unlikely at these lengths, but
    // "unlikely" is not "impossible" and a 500 on a create would be a poor way
    // to find out. A retired key counts as taken, whoever retired it.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = generateShortLinkKey(visibility);
      const taken = await prisma.shortLink.findUnique({ where: { key: candidate } });
      if (!taken && !(await retiredKey(candidate))) {
        return { key: candidate, isManual: false, reclaims: false };
      }
    }
    throw new ConflictError({ messageKey: "short_link.key_generation_failed" });
  }

  const key = input.key.trim();
  if (key.length < MIN_MANUAL_KEY_LENGTH || key.length > MAX_KEY_LENGTH) {
    throw new ValidationError({ key: "short_link.key_length" });
  }
  if (!MANUAL_KEY_PATTERN.test(key)) {
    throw new ValidationError({ key: "short_link.key_charset" });
  }
  if (isReservedKey(key, routeSegments)) {
    throw new ValidationError({ key: "short_link.key_reserved" });
  }
  // 🔒 An operator may not hand-pick a short key for a target that is not
  // public. The whole entropy rule would otherwise be one form field away from
  // being switched off, and the person switching it off would not know that is
  // what they were doing.
  if (visibility === "private") {
    throw new ValidationError({ key: "short_link.key_manual_private_target" });
  }
  const taken = await prisma.shortLink.findUnique({ where: { key } });
  if (taken) throw new ConflictError({ messageKey: "short_link.key_exists" });
  return { key, isManual: true, reclaims: await mayTakeRetiredKey(key, organizationId) };
}

/** The claim on a retired key, or null for a key nobody has retired (#1124). */
function retiredKey(key: string) {
  return prisma.shortLinkKeyClaim.findUnique({ where: { key } });
}

/**
 * 🔒 Whether `organizationId` is taking back a key it retired — true — or the
 * key was never retired — false (#1124). Anyone else is refused.
 *
 * Every code printed with a retired key still leads here, so it may go back
 * only to the organisation that retired it: those codes are its own. Anyone
 * else gets the answer a live key gets, and so does everyone once that
 * organisation is gone (a null holder matches no organisation). The 409 says
 * nothing a guest could not learn: a manual key is refused for a non-public
 * target, so every one was public.
 */
async function mayTakeRetiredKey(key: string, organizationId: string): Promise<boolean> {
  const claim = await retiredKey(key);
  if (claim && claim.organizationId !== organizationId) {
    throw new ConflictError({ messageKey: "short_link.key_exists" });
  }
  return claim !== null;
}

/**
 * Record the keys of every link an organisation holds as retired, inside the
 * transaction that deletes the organisation (#1124).
 *
 * The links cascade away with it (`short_links_organization_id_fkey`). The
 * claims survive it with a null holder, because their foreign key is
 * `SetNull`, and a key with no holder can never be taken again — the rule
 * `claimOrganizationKey` applies to the organisation's own key (#971).
 */
export async function retireShortLinkKeysOf(
  tx: Prisma.TransactionClient,
  organizationId: string,
): Promise<void> {
  const links = await tx.shortLink.findMany({
    where: whereForOrg("own_org", organizationId),
    select: { key: true },
  });
  if (links.length === 0) return;
  await tx.shortLinkKeyClaim.createMany({
    data: links.map(({ key }) => ({ key, organizationId })),
    skipDuplicates: true,
  });
}

/**
 * The retirement above, as content's step in an organisation's delete (M76
 * T76.2): the kernel runs it inside the transaction that deletes the
 * organisation, whether content is enabled or not, since the links cascade
 * away either way.
 */
export const shortLinkKeysKept = defineOrganizationDeleteStep({
  key: "content.short_link_keys",
  description:
    "Retires the keys of the organisation's short links, which cascade away with it, so no " +
    "printed code can be taken by whoever comes next (#1124).",
  run: retireShortLinkKeysOf,
});

/**
 * Which KIND of target a PATCH is asking for (#1009).
 *
 * 🔴 `resolveTarget` inferred the kind from its input — `input.targetType ??
 * (input.targetEntryId ? "ENTRY" : "URL")` — and `updateShortLink` handed it
 * the row MERGED with the patch. The row always carries a type, so
 * `input.targetType` was never undefined on that path and the inference was
 * dead: the row's existing kind always won. A `PATCH { targetUrl: "/moved" }`
 * on a link pointing at an entry answered **200** with `targetUrl` still null,
 * and the printed code still pointed where it did.
 *
 * The URL-to-entry direction is the worse one: an operator moving a live
 * campaign link onto a content entry gets a 200, and the link keeps sending
 * traffic to the page the campaign was moved off.
 *
 * So the kind is decided from what the PATCH actually supplied, before the
 * merge hides it. Supplying both fields without a type is refused rather than
 * guessed — switching a link's target kind by inference is one thing, choosing
 * between two targets the caller named is another.
 */
function patchedTargetType(
  row: { targetType: string },
  input: Partial<ShortLinkInput>,
): "ENTRY" | "URL" {
  if (input.targetType) return input.targetType;
  const entry = input.targetEntryId !== undefined && input.targetEntryId !== null;
  const url = input.targetUrl !== undefined && input.targetUrl !== null;
  if (entry && url) {
    throw new ValidationError(
      {
        targetEntryId: "short_link.target_ambiguous",
        targetUrl: "short_link.target_ambiguous",
      },
      { messageKey: "short_link.target_ambiguous" },
    );
  }
  if (entry) return "ENTRY";
  if (url) return "URL";
  // The stored column is a string to Prisma; anything that is not `ENTRY` is
  // the URL kind, which is the same reading `resolveTarget` has always had.
  return row.targetType === "ENTRY" ? "ENTRY" : "URL";
}

/**
 * Validate the destination, whichever kind it is.
 *
 * `organizationId` is the organisation that OWNS the link — the acting one on
 * a create, the row's own on a PATCH, the entry's on an automatic mint.
 */
async function resolveTarget(input: ShortLinkInput, publicWebUrl: string, organizationId: string) {
  const targetType = input.targetType ?? (input.targetEntryId ? "ENTRY" : "URL");

  if (targetType === "ENTRY") {
    const targetEntryId = input.targetEntryId ?? null;
    if (!targetEntryId) throw new ValidationError({ targetEntryId: "short_link.target_required" });
    // Narrowed to the LINK's organisation (#1006), and to that one only. An
    // entry belonging to another is reported as MISSING rather than as
    // forbidden, which is the same answer a nonexistent id gets — a "you may
    // not" would confirm it exists.
    //
    // `own_org` even for a caller whose grant reaches every organisation. The
    // link's owner can read it; a link in A naming B's entry would hand B's
    // entry id to every operator in A, which is the disclosure this narrowing
    // exists to prevent. A supervisor linking B's content acts IN B.
    const entry = await prisma.entry.findFirst({
      // …and outside the trash (F-424): a trashed page keeps its status, and
      // is not a destination anybody may choose.
      where: { id: targetEntryId, deletedAt: null, ...whereForOrg("own_org", organizationId) },
      select: { status: true },
    });
    if (!entry) throw new ValidationError({ targetEntryId: "short_link.target_entry_missing" });
    return { targetType, targetEntryId, targetUrl: null, entryStatus: entry.status };
  }

  if (!input.targetUrl) throw new ValidationError({ targetUrl: "short_link.target_required" });
  try {
    // The SAME validator, the same allow-list, the same corpus.
    const verdict = validateRedirectTarget(
      input.targetUrl,
      await allowedRedirectHosts(publicWebUrl),
    );
    return {
      targetType: "URL" as const,
      targetEntryId: null,
      targetUrl: verdict.target,
      entryStatus: null,
    };
  } catch (error) {
    if (error instanceof RedirectTargetError)
      throw new ValidationError({ targetUrl: error.reason });
    throw error;
  }
}

function parseExpiry(
  value: string | Date | null | undefined,
  /** The expiry the link already has: re-sending it unchanged is not a new decision. */
  current?: Date | null,
): Date | null {
  if (value === undefined || value === null || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime()))
    throw new ValidationError({ expiresAt: "short_link.bad_expiry" });
  // An end in the past is a link that never works (F-425). Refused when it is
  // written; an expiry that merely LAPSED later is not touched by this.
  if (date.getTime() <= Date.now() && current?.getTime() !== date.getTime()) {
    throw new ValidationError({ expiresAt: "short_link.expiry_in_past" });
  }
  return date;
}

/** An operator's create: the link belongs to the organisation they act in. */
export async function createShortLink(
  actor: ShortLinkActor,
  input: ShortLinkInput,
  publicWebUrl: string,
  /** The answering app's `routeSegments`: a module's words, beside the core's list. */
  routeSegments: ReadonlySet<string>,
) {
  return insertShortLink(
    { organizationId: actor.organizationId, createdById: actor.id },
    input,
    publicWebUrl,
    routeSegments,
  );
}

/**
 * Write a link for an owner — an operator's organisation, or an entry's when a
 * content type mints one (#1006).
 *
 * The key is checked against the WHOLE instance (`resolveKey`), and that is
 * the half of the old `global_()` declaration that was right: a path in the
 * instance's address space can go to one place only, so the first organisation
 * to claim `/s/spring` holds it and the second is told it is taken. That 409
 * discloses nothing a guest could not learn by following `/s/spring` — a
 * manual key is refused for a non-public target, so every key a person can
 * choose is already public.
 */
async function insertShortLink(
  owner: { organizationId: string; createdById: string | null },
  input: ShortLinkInput,
  publicWebUrl: string,
  routeSegments: ReadonlySet<string>,
) {
  const target = await resolveTarget(input, publicWebUrl, owner.organizationId);
  const visibility = visibilityOf(target.targetType, target.entryStatus);
  const { key, isManual, reclaims } = await resolveKey(
    input,
    visibility,
    owner.organizationId,
    routeSegments,
  );

  const created = await prisma.$transaction(async (tx) => {
    if (reclaims) {
      // Consumed with the create, and only while it is still this
      // organisation's: a claim whose holder was deleted in between is no
      // longer anybody's to take.
      const { count } = await tx.shortLinkKeyClaim.deleteMany({
        where: { key, organizationId: owner.organizationId },
      });
      if (count === 0) throw new ConflictError({ messageKey: "short_link.key_exists" });
    }
    return tx.shortLink.create({
      data: {
        key,
        isManual,
        organizationId: owner.organizationId,
        targetType: target.targetType,
        targetEntryId: target.targetEntryId,
        targetUrl: target.targetUrl,
        expiresAt: parseExpiry(input.expiresAt),
        enabled: input.enabled ?? true,
        note: input.note ?? null,
        createdById: owner.createdById,
      },
    });
  });
  await recordAudit({
    actorId: owner.createdById,
    // The link's organisation, named rather than read from the request: an
    // automatic mint has no request organisation, and its row belongs in the
    // log of the organisation whose entry it points at.
    organizationId: owner.organizationId,
    action: AuditAction.ShortLinkCreate,
    targetType: AuditTargetType.ShortLink,
    targetId: created.id,
    // The KEY is recorded and it is not a secret from an operator who may read
    // the audit log — they can read the link itself. What is not recorded is
    // anything about who followed it.
    metadata: { key, targetType: target.targetType, visibility, isManual },
  });
  return withActor(created);
}

export async function updateShortLink(
  actor: ShortLinkActor,
  id: string,
  input: Partial<ShortLinkInput>,
  publicWebUrl: string,
) {
  const row = await getShortLink(id, actor);
  const data: Prisma.ShortLinkUpdateInput = {};

  if (input.targetUrl !== undefined || input.targetEntryId !== undefined || input.targetType) {
    // The kind comes from the PATCH, not from the merge (#1009) — see
    // `patchedTargetType`. Passed in explicitly so the merged object cannot
    // answer the question the patch already answered.
    const targetType = patchedTargetType(row, input);
    // No cast: with `targetType` supplied the merged object already satisfies
    // `ShortLinkInput`, and the assertion that used to be needed here is what
    // let the untyped merge through in the first place.
    // Against the ROW's organisation, not the caller's: a supervisor acting
    // elsewhere may edit the link, but may not point it outside its owner.
    const target = await resolveTarget(
      { ...row, ...input, targetType },
      publicWebUrl,
      row.organizationId,
    );
    // 🔒 Re-check the entropy rule: a link pointed at a DRAFT after being
    // created against a published entry would otherwise keep its short key.
    //
    // 🔴 This asked `row.isManual` and therefore missed the case the sentence
    // above describes (#1008). A key an operator TYPED is one way to arrive at a
    // short key on a private target; a key this service GENERATED against a
    // published entry is the other, and it is the one the comment names.
    //
    // The question is about the KEY, not about who chose it: does it carry
    // enough entropy for a target that is not public? A link minted while the
    // entry was a draft already has the long key and may be repointed freely.
    const visibility = visibilityOf(target.targetType, target.entryStatus);
    if (visibility === "private" && row.key.length < PRIVATE_KEY_LENGTH) {
      // Refused rather than re-minted. The key may be printed on a box; silently
      // replacing it destroys a URL that is in the world, to satisfy a rule
      // about a target that is not public yet. Making a new link is the
      // operator's call, and it is one they can make.
      //
      // The OTHER door into the same state — unpublishing the entry a short
      // key already points at — deliberately does not re-check (#1102).
      // Re-minting there destroys the printed URL for the same reason as here,
      // disabling writes `enabled`, which is the operator's column, and
      // refusing would let a short link block an urgent unpublish. What makes
      // that acceptable is the resolver: a draft target answers exactly as a
      // key that never existed (`short-link-resolver.ts:destinationOf`), and
      // the key was public already, because it was minted while the entry was.
      // The residual is the moment of re-publication, which the key announces
      // no earlier than the page itself does.
      throw new ValidationError(
        { targetEntryId: "short_link.key_too_short_for_private_target" },
        { messageKey: "short_link.key_too_short_for_private_target" },
      );
    }
    data.targetType = target.targetType;
    data.targetUrl = target.targetUrl;
    data.targetEntry = target.targetEntryId
      ? { connect: { id: target.targetEntryId } }
      : { disconnect: true };
  }
  if (input.expiresAt !== undefined) data.expiresAt = parseExpiry(input.expiresAt, row.expiresAt);
  if (input.enabled !== undefined) data.enabled = input.enabled;
  if (input.note !== undefined) data.note = input.note;

  const updated = await prisma.shortLink.update({ where: { id: row.id }, data });
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.ShortLinkUpdate,
    targetType: AuditTargetType.ShortLink,
    targetId: row.id,
    metadata: { key: row.key, enabled: updated.enabled },
  });
  return withActor(updated);
}

export async function deleteShortLink(actor: ShortLinkActor, id: string): Promise<void> {
  // The sharper half of #1006: a foreign operator taking down the short code
  // another shop printed on a box, with an audit row attributing it to them.
  // Narrowed by the link's own organisation now, for either kind of target.
  const row = await getShortLink(id, actor);
  // The key is retired with the row, in one transaction (#1124): a printed code
  // must never be free for somebody else to point at their own page.
  await prisma.$transaction([
    prisma.shortLink.delete({ where: { id: row.id } }),
    prisma.shortLinkKeyClaim.upsert({
      where: { key: row.key },
      create: { key: row.key, organizationId: row.organizationId },
      update: { organizationId: row.organizationId, retiredAt: new Date() },
    }),
  ]);
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.ShortLinkDelete,
    targetType: AuditTargetType.ShortLink,
    targetId: row.id,
    metadata: { key: row.key, clickCount: row.clickCount },
  });
}

/**
 * What the reads and the by-id writes need from the caller: the organisation
 * they act in, and how far their grant for THIS verb reaches (#1006).
 *
 * Required, both of them. The previous shape had them optional and defaulted
 * to no narrowing at all, which is how a list was once handed the query and
 * nothing else.
 */
export interface ShortLinkReach {
  organizationId: string;
  orgScope: OrgScope;
}

/**
 * One link, in the caller's reach — narrowed by the LINK's own organisation
 * (#1006).
 *
 * This replaced a narrowing by the TARGET's organisation, which could only
 * cover the half of the table that pointed at an entry: a URL-target link had
 * no organisation anywhere on it, so an operator in one tenant could still
 * edit — and DELETE — a code another tenant had printed on a box.
 */
export async function getShortLink(id: string, reach: ShortLinkReach) {
  const row = await prisma.shortLink.findFirst({
    where: { id, ...whereForOrg(reach.orgScope, reach.organizationId) },
  });
  if (!row) throw new NotFoundError({ messageKey: "short_link.not_found" });
  return row;
}

export async function getShortLinkWithActor(id: string, reach: ShortLinkReach) {
  return withActor(await getShortLink(id, reach));
}

export interface ShortLinkListQuery extends ListQueryInput {
  enabled?: boolean;
  search?: string;
}

export async function listShortLinks(query: ShortLinkListQuery, reach: ShortLinkReach) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = shortLinkListContract.resolve(query, dateContext);
  // AND, not a spread (#694). `key` is this contract's tiebreaker as well as
  // the column a search matches on, so an `ids` filter and a search were one
  // key: whichever came last decided, and the caller was told neither.
  const predicate: Prisma.ShortLinkWhereInput = {
    AND: [
      where,
      ...(query.enabled !== undefined ? [{ enabled: query.enabled }] : []),
      // Case-insensitive, and the metacharacters escaped (#1007). `contains` is
      // `LIKE` on PostgreSQL, so a code read off a printed box in capitals
      // found nothing — and a search for `%` matched every row, because Prisma
      // parameterises the value without escaping what LIKE reads inside it.
      //
      // Measured before changing it: `LIKE '%x%'` and `ILIKE '%x%'` produce the
      // SAME plan and the same cost (Seq Scan, 0.00..11.25) — a leading wildcard
      // cannot use the btree on `key` either way, so this buys nothing and costs
      // nothing. See §12.12; the index for it, when the table is big enough to
      // need one, is a trigram GIN that serves both.
      ...(query.search
        ? [{ key: { contains: escapeLikePattern(query.search), mode: "insensitive" as const } }]
        : []),
      whereForOrg(reach.orgScope, reach.organizationId),
    ],
  };
  const [rows, total] = await prisma.$transaction([
    prisma.shortLink.findMany({ where: predicate, orderBy, skip: page.skip, take: page.take }),
    prisma.shortLink.count({ where: predicate }),
  ]);
  return { shortLinks: await withActors(rows), ...pageMeta(total, page) };
}

/**
 * The per-day click series (T47.2b AC5).
 *
 * Counts and days, and nothing else — this is what M43's reporting reads, and
 * there is deliberately nothing per-visitor for it to read even if it asked.
 *
 * 🔴 SUMMED across campaigns since M65 T65.3, and that is not a refinement: the
 * table now holds one row per link per day PER CAMPAIGN, so the previous
 * `findMany` would have returned the same day several times over, each with a
 * fraction of its clicks. This endpoint's promise is one point per day, and a
 * dimension added underneath a reader that does not know about it is how a
 * chart quietly starts lying. The campaign breakdown is the report's job
 * (`links.short_link_campaigns`), not this endpoint's.
 */
export async function shortLinkClickSeries(
  id: string,
  reach: ShortLinkReach,
  from?: Date,
  to?: Date,
) {
  // The two remaining by-id reads narrow with the rest (#1006). A click series
  // is how many people followed another shop's campaign, and the QR below is
  // their code rendered on demand.
  const link = await getShortLink(id, reach);
  const rows = await prisma.shortLinkClickDay.groupBy({
    by: ["day"],
    where: {
      shortLinkId: link.id,
      // 🔴 `lt`, not `lte` (#1011, §6.11 option A). `to` was INCLUSIVE, so
      // `?to=2026-09-07` and `?from=2026-09-07` both contained the 7th and its
      // clicks: a panel stitching two adjacent windows counted that day twice.
      // Every other range on this resource is half-open and says so in as many
      // words — the list contract's own `createdTo` description reads "two
      // adjacent ranges cover everything once and nothing twice" — and this
      // endpoint declared its querystring inline with no description at all, so
      // nothing told a caller which of the two conventions they had.
      ...(from || to ? { day: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}),
    },
    _sum: { count: true },
    orderBy: { day: "asc" },
  });
  const series = rows.map((row) => ({
    day: row.day.toISOString().slice(0, 10),
    count: row._sum.count ?? 0,
  }));
  return {
    shortLinkId: link.id,
    key: link.key,
    // 🔴 The WINDOW's sum, not the lifetime count (#1011). It was
    // `link.clickCount` regardless of `from` and `to` while `series` was
    // filtered, so a request for an empty October answered `{ total: 15,
    // series: [] }` — and a client writing "15 clicks in October" over an empty
    // chart was reading the contract as published. `lifetimeTotal` carries the
    // other figure under a name that says which it is, so nothing is lost.
    total: series.reduce((sum, point) => sum + point.count, 0),
    lifetimeTotal: link.clickCount,
    series,
  };
}

/**
 * A QR code for a short link (M65 T65.4, #498).
 *
 * ## 🔒 AC 5 — a code for a link that is already dead is a DECISION
 *
 * Printed material outlives the link. A code on a box is still on the box after
 * somebody disables the link it points at, so "may a QR be generated for a
 * disabled or expired link" is a real question with a real answer, and the
 * answer here is: **yes, but only when the caller says so.**
 *
 * Refusing outright would be wrong. An operator reprinting packaging needs the
 * code for the link that is already printed on it, and a link temporarily
 * switched off during a campaign pause is exactly that case.
 *
 * Generating silently would also be wrong, and is the more expensive mistake:
 * the code goes to a printer, ten thousand boxes are made, and every one of them
 * carries a URL that answers 404. So an inactive link is REFUSED by default and
 * generated on `includeInactive` — the operator has to state that they know,
 * and the refusal names which of the two states it is so they can decide.
 */
export async function shortLinkQrCode(
  id: string,
  storefrontUrlOf: (organizationId: string) => Promise<string>,
  reach: ShortLinkReach,
  options: QrOptions & { includeInactive?: boolean } = {},
) {
  const link = await getShortLink(id, reach);
  const expired = link.expiresAt !== null && link.expiresAt.getTime() <= Date.now();
  const inactive = !link.enabled || expired;

  if (inactive && options.includeInactive !== true) {
    throw new ConflictError({
      messageKey: expired ? "short_link.qr_expired" : "short_link.qr_disabled",
    });
  }

  const url = shortLinkPublicUrl(await storefrontUrlOf(link.organizationId), link.key);
  const code = qrSvgFor(url, options);
  // Live means it answers: an entry target that is a draft or in the trash
  // answers 404 whatever the link says (F-425).
  let targetAnswers = true;
  if (link.targetType === "ENTRY") {
    const target = link.targetEntryId
      ? await prisma.entry.findFirst({
          where: { id: link.targetEntryId, deletedAt: null },
          select: { status: true },
        })
      : null;
    targetAnswers = target?.status === "PUBLISHED";
  }
  return { ...code, url, key: link.key, live: !inactive && targetAnswers };
}

/**
 * The content-type config flag that opts a type into automatic short links.
 *
 * On `ContentType.config` rather than a column, like every other per-type
 * switch here: a type is DATA, so a new behaviour it can opt into must not need
 * a migration.
 */
export const AUTO_SHORT_LINK_CONFIG_KEY = "autoShortLink";

/** For a write that chooses no key: the route segments are never read. */
const NO_ROUTE_SEGMENTS: ReadonlySet<string> = new Set();

/**
 * Mint a link for a new entry, when its content type asked for one (T47.2a AC5).
 *
 * Best-effort and deliberately swallowed: a content type opting into short
 * links must never be able to make CREATING AN ENTRY fail. The link is a
 * convenience; the entry is the work.
 *
 * The entropy rule still applies — an unpublished entry gets the long key, so
 * turning this on for a type does not quietly hand out guessable links to
 * everything the team has in progress.
 */
export async function mintShortLinkForEntry(
  entry: { id: string; organizationId: string },
  publicWebUrl = "",
): Promise<void> {
  const entryId = entry.id;
  try {
    // Read through the CONTENT TYPE rather than the entry: what this needs is
    // the type's opt-in flag, which is instance-wide configuration, and going
    // via the type keeps this off the organisation-scoped `Entry` entirely.
    const type = await prisma.contentType.findFirst({
      where: { entries: { some: { id: entryId } } },
      select: { config: true },
    });
    const config = type?.config;
    const enabled =
      typeof config === "object" && config !== null && !Array.isArray(config)
        ? (config as Record<string, unknown>)[AUTO_SHORT_LINK_CONFIG_KEY] === true
        : false;
    if (!enabled) return;

    const existing = await prisma.shortLink.findFirst({
      where: { targetEntryId: entryId, ...whereForOrg("own_org", entry.organizationId) },
    });
    if (existing) return;
    // Owned by the ENTRY's organisation (#1006): a link to a tenant's page is
    // that tenant's to edit, whoever's content type asked for it.
    await insertShortLink(
      { organizationId: entry.organizationId, createdById: null },
      { targetType: "ENTRY", targetEntryId: entryId },
      publicWebUrl,
      // No key is chosen here, and only a chosen key is held to the reserved
      // words (`resolveKey`).
      NO_ROUTE_SEGMENTS,
    );
  } catch (error) {
    logger.warn({ err: error, entryId }, "could not mint an automatic short link");
  }
}

async function withActors<T extends { createdById: string | null }>(rows: T[]) {
  const actors = await resolveAdminActors(rows.map((row) => row.createdById));
  return rows.map((row) => ({
    ...row,
    actor: row.createdById ? (actors.get(row.createdById) ?? null) : null,
  }));
}

async function withActor<T extends { createdById: string | null }>(row: T) {
  return (await withActors([row]))[0]!;
}
