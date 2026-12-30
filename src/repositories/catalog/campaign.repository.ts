import { prisma } from "../../database/prisma.js";
import type { Campaign, Prisma } from "../../generated/prisma/client.js";
import { emit } from "../../services/events/emit.js";
import {
  CAMPAIGN_CHANGED,
  CAMPAIGN_ENDED,
  CAMPAIGN_STARTED,
  type CampaignChangedPayload,
  type CampaignRunPayload,
} from "../../modules/commerce/public/events.js";

/** Persistence for campaigns (M29 T29.11). */

const campaignOrder = [{ priority: "desc" as const }, { key: "asc" as const }];

/** The paginated read behind `GET /admin/commerce/campaigns` (#531). */
export async function listCampaignsPage({
  skip,
  take,
  filter,
  orderBy,
}: {
  skip: number;
  take: number;
  /** The list contract's date range and sort (#544 T544.4). */
  filter?: Prisma.CampaignWhereInput;
  orderBy?: Prisma.CampaignOrderByWithRelationInput[];
}) {
  const where = filter ?? {};
  const [rows, total] = await prisma.$transaction([
    prisma.campaign.findMany({ where, orderBy: orderBy ?? campaignOrder, skip, take }),
    prisma.campaign.count({ where }),
  ]);
  return { rows, total };
}

export function findCampaignById(id: string) {
  return prisma.campaign.findUnique({ where: { id } });
}

/**
 * DELETED with #842's repair — the only caller was `createCampaignForAdmin`'s
 * pre-check, and a pre-check on a fact the unique index already enforces is the
 * defect that issue is about. Left as a comment for one release because a
 * lookup by key looks like something a future reader will want: if you need
 * one, you need it for a READ, and a write must let the index answer.
 */

/** `commerce.campaign.changed`, in the transaction of the change, with the window as it now stands. */
function campaignChanged(
  tx: Prisma.TransactionClient,
  campaign: Campaign,
  change: CampaignChangedPayload["change"],
) {
  return emit(tx, CAMPAIGN_CHANGED, {
    campaignId: campaign.id,
    key: campaign.key,
    scope: campaign.scope,
    isActive: campaign.isActive,
    ...(campaign.startsAt ? { startsAt: campaign.startsAt.toISOString() } : {}),
    ...(campaign.endsAt ? { endsAt: campaign.endsAt.toISOString() } : {}),
    change,
  });
}

/** A campaign as the events of its running name it. */
const runOf = (campaign: Campaign): CampaignRunPayload => ({
  campaignId: campaign.id,
  key: campaign.key,
  scope: campaign.scope,
  ...(campaign.startsAt ? { startsAt: campaign.startsAt.toISOString() } : {}),
  ...(campaign.endsAt ? { endsAt: campaign.endsAt.toISOString() } : {}),
});

/**
 * Says what became true of a campaign since it was last told: that it runs, or
 * that it stopped (#295, D-016). The caller holds the row's lock, by its own
 * write or `FOR UPDATE`, so of two that ask at once the second finds it told.
 *
 * What was told is compared with what is, rather than each edge looked up in a
 * list of edges told: a window moved while it runs is then no news, and a
 * campaign switched off in the middle of its window has ended, though neither
 * is an edge of the clock.
 *
 * One case is an edge of the clock alone. A window that opened AND closed with
 * nobody running this (the worker was down) left nothing to compare, so both are
 * told, late: pages may have been drawn with its price. It is known by its end,
 * which was not told and is later than the operator's last change of it.
 */
async function tellRunning(
  tx: Prisma.TransactionClient,
  campaign: Campaign,
  now: Date,
): Promise<number> {
  const { startsAt, endsAt, toldRunning, toldEndAt } = campaign;
  const over = endsAt !== null && endsAt <= now;
  const running = campaign.isActive && !over && (startsAt === null || startsAt <= now);
  const missed =
    !running &&
    !toldRunning &&
    over &&
    campaign.isActive &&
    campaign.updatedAt < endsAt &&
    (startsAt === null || startsAt < endsAt) &&
    toldEndAt?.getTime() !== endsAt.getTime();
  if (running === toldRunning && !missed) return 0;

  if (running || missed) await emit(tx, CAMPAIGN_STARTED, runOf(campaign));
  if (!running) await emit(tx, CAMPAIGN_ENDED, runOf(campaign));
  // Raw, so `updated_at` stays the operator's last change.
  await tx.$executeRaw`
    UPDATE "campaigns" SET "told_running" = ${running}, "told_end_at" = ${over ? endsAt : null}
     WHERE "id" = ${campaign.id}`;
  return missed ? 2 : 1;
}

/** Tells every campaign whose window opened or closed since the last run. Returns how many events. */
export function tellCampaignEdges(now: Date = new Date()): Promise<number> {
  return prisma.$transaction(async (tx) => {
    // The same questions `tellRunning` asks, so the table is not read whole.
    const due = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "campaigns"
       WHERE "told_running" <> ("is_active" AND ("starts_at" IS NULL OR "starts_at" <= ${now})
                                            AND ("ends_at" IS NULL OR "ends_at" > ${now}))
          OR ("is_active" AND "ends_at" <= ${now} AND "updated_at" < "ends_at"
              AND "told_end_at" IS DISTINCT FROM "ends_at")
       ORDER BY "id"
         FOR UPDATE SKIP LOCKED`;
    const campaigns = await tx.campaign.findMany({
      where: { id: { in: due.map((row) => row.id) } },
      orderBy: { id: "asc" },
    });
    let told = 0;
    for (const campaign of campaigns) told += await tellRunning(tx, campaign, now);
    return told;
  });
}

export function createCampaign(data: Prisma.CampaignUncheckedCreateInput) {
  return prisma.$transaction(async (tx) => {
    const made = await tx.campaign.create({ data });
    await campaignChanged(tx, made, "created");
    await tellRunning(tx, made, new Date());
    return made;
  });
}

export function updateCampaign(id: string, data: Prisma.CampaignUncheckedUpdateInput) {
  return prisma.$transaction(async (tx) => {
    const changed = await tx.campaign.update({ where: { id }, data });
    await campaignChanged(tx, changed, "updated");
    await tellRunning(tx, changed, new Date());
    return changed;
  });
}

/**
 * Delete the campaign if it is there, and say whether it was (#842).
 *
 * `deleteMany` rather than `delete`, read with the row it takes inside the same
 * transaction for `commerce.campaign.changed`: the caller's pre-check and this write used
 * to be two statements, so a row that vanished between them threw `P2025` and
 * escaped the handler as a 500 where the contract documents 404. One statement
 * asks and answers.
 */
export function deleteCampaign(id: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    // The row as it was, for the event; the delete still answers whether there
    // was one, so a row another request took meanwhile is a 404, not a 500.
    await tx.$executeRaw`SELECT 1 FROM "campaigns" WHERE "id" = ${id} FOR UPDATE`;
    const before = await tx.campaign.findUnique({ where: { id } });
    const { count } = await tx.campaign.deleteMany({ where: { id } });
    if (count === 0 || !before) return false;
    await campaignChanged(tx, before, "deleted");
    if (before.toldRunning) await emit(tx, CAMPAIGN_ENDED, runOf(before));
    return true;
  });
}

/**
 * Every campaign that could apply at `at`: active, and inside its window. Read
 * ONCE per request into the price context — resolution itself is pure, so a
 * page of products costs this single query however many cards it has.
 *
 * Only what the resolver reads (`ResolvedCampaign`): every price a shop shows
 * waits for these rows, and a column nothing reads is still built into an
 * object for each of them (#334).
 */
export function findActiveCampaigns(at: Date) {
  return prisma.campaign.findMany({
    where: {
      isActive: true,
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: at } }] },
        { OR: [{ endsAt: null }, { endsAt: { gt: at } }] },
      ],
    },
    orderBy: [{ priority: "desc" }, { key: "asc" }],
    select: {
      id: true,
      key: true,
      name: true,
      discountKind: true,
      value: true,
      currencyCode: true,
      scope: true,
      targets: true,
      startsAt: true,
      endsAt: true,
      priority: true,
      stackable: true,
      badgeLabel: true,
    },
  });
}

/** Term ids for a page of entries, in one query (the TERM scope's input). */
export async function findTermIdsForEntries(entryIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (entryIds.length === 0) return out;
  const rows = await prisma.entryTerm.findMany({
    where: { entryId: { in: entryIds } },
    select: { entryId: true, termId: true },
  });
  for (const row of rows) {
    const list = out.get(row.entryId);
    if (list) list.push(row.termId);
    else out.set(row.entryId, [row.termId]);
  }
  return out;
}
