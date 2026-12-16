import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * The two M45 tables: the vendor configurations and the usage ledger.
 *
 * Deliberately thin. The decisions — whether a call is allowed to happen, what
 * it cost, what a credential is worth reading — live in the services above;
 * this is the reading and the writing.
 */

export type AutomationProviderRow = Prisma.AutomationProviderGetPayload<object>;

export function findAutomationProviderByKey(key: string): Promise<AutomationProviderRow | null> {
  return prisma.automationProvider.findUnique({ where: { key } });
}

export function findAutomationProviderById(id: string): Promise<AutomationProviderRow | null> {
  return prisma.automationProvider.findUnique({ where: { id } });
}

/**
 * The enabled configurations for a purpose, in ROUTE ORDER (M61 T61.3, #460):
 * position 0 is the primary, the rest are its fallbacks — M41's route shape.
 * Ties break on `key`, which was the whole selection rule before fallbacks
 * existed, so an instance that never sets a position resolves as it always
 * did.
 */
export function listEnabledProvidersForPurpose(purpose: string): Promise<AutomationProviderRow[]> {
  return prisma.automationProvider.findMany({
    where: { purpose, enabled: true },
    orderBy: [{ position: "asc" }, { key: "asc" }],
  });
}

export function listAutomationProviders(purpose?: string): Promise<AutomationProviderRow[]> {
  return prisma.automationProvider.findMany({
    where: purpose ? { purpose } : {},
    orderBy: [{ purpose: "asc" }, { key: "asc" }],
  });
}

export function createAutomationProvider(
  data: Prisma.AutomationProviderUncheckedCreateInput,
): Promise<AutomationProviderRow> {
  return prisma.automationProvider.create({ data });
}

export function updateAutomationProvider(
  id: string,
  data: Prisma.AutomationProviderUncheckedUpdateInput,
): Promise<AutomationProviderRow> {
  return prisma.automationProvider.update({ where: { id }, data });
}

export function deleteAutomationProvider(id: string): Promise<AutomationProviderRow> {
  return prisma.automationProvider.delete({ where: { id } });
}

// --- the ledger -------------------------------------------------------------

// --- provider health (M61 T61.3) — the breaker's row, one per provider ------

export function findProviderHealth(providerId: string) {
  return prisma.automationProviderHealth.findUnique({ where: { providerId } });
}

export function upsertProviderHealth(
  providerId: string,
  data: {
    consecutiveOutages?: number;
    openedAt?: Date | null;
    cooldownUntil?: Date | null;
    lastFailureAt?: Date | null;
    lastErrorClass?: string | null;
    failureCount?: number;
  },
) {
  return prisma.automationProviderHealth.upsert({
    where: { providerId },
    create: { providerId, ...data },
    update: data,
  });
}

export function bumpProviderSuccess(providerId: string) {
  return prisma.automationProviderHealth.upsert({
    where: { providerId },
    create: { providerId, successCount: 1, lastSuccessAt: new Date() },
    update: {
      successCount: { increment: 1 },
      lastSuccessAt: new Date(),
      // A success is what closes the breaker: recovery is proved by a probe
      // getting through, never by a clock alone.
      consecutiveOutages: 0,
      openedAt: null,
      cooldownUntil: null,
      lastErrorClass: null,
    },
  });
}

export function createModelUsage(
  data: Prisma.ModelUsageUncheckedCreateInput,
): Promise<{ id: string }> {
  return prisma.modelUsage.create({ data, select: { id: true } });
}

/**
 * What has been spent since `since`, in minor units.
 *
 * Not narrowed by organisation, deliberately: the alerts are measured against
 * the WHOLE spend (see `scoped-tables.ts`), and a per-tenant figure would let
 * an instance pass a threshold it had actually crossed.
 */
/**
 * What the instance has spent on model vendors since a moment, **per currency**.
 *
 * 🔴 GROUPED, for the reason the notification ledger's twin is (M68 T68.3,
 * #686). This was a bare `_sum` across every row, so spend in two currencies
 * added to a quantity that is not money in either — and `ModelUsage.currencyCode`
 * is not even nullable, so every row carries one and the sum crosses all of
 * them. #686 named only the notification alert; this is the same defect in the
 * same control, and the alert is what the owner's deliberately-uncapped spend
 * policy rests its whole weight on. Converting is `convertSpend`'s job.
 *
 * 🔴 A REFUSAL IS EXCLUDED, matching the notification ledger's twin. A refused
 * call reached no vendor and is billed by nobody. It carries `costMinor = 0`
 * today — `recordModelUsage` derives the cost from units it never sent — so
 * this filter changes no number that exists. That is exactly why it is here:
 * the read agreed with the rule only by accident of a default, and a later
 * refusal path that records what a partial call consumed would have put money
 * nobody owes into the one control an uncapped policy rests on.
 *
 * A MEMORY serve is excluded for the same reason (M61 T61.1): no vendor saw
 * it, and its `avoidedCostMinor` is money that was NOT spent — summing it here
 * would report the saving as spend.
 */
export async function spendByCurrencySince(
  since: Date,
): Promise<{ currencyCode: string | null; costMinor: number }[]> {
  const rows = await prisma.modelUsage.groupBy({
    by: ["currencyCode"],
    _sum: { costMinor: true },
    where: { createdAt: { gte: since }, outcome: { notIn: ["REFUSED", "MEMORY_HIT"] } },
  });
  return rows.map((row) => ({
    currencyCode: row.currencyCode,
    costMinor: row._sum.costMinor ?? 0,
  }));
}

/** How many calls one actor made since `since` — the per-actor rate limit's read. */
export function countUsageForActor(
  actorId: string,
  since: Date,
  opts: { actionKey?: string } = {},
): Promise<number> {
  return prisma.modelUsage.count({
    where: {
      actorId,
      createdAt: { gte: since },
      ...(opts.actionKey ? { actionKey: opts.actionKey } : {}),
      // A refusal is not a call the vendor saw, so it does not consume the
      // allowance — otherwise being rate-limited would extend the rate limit.
      // A memory serve reached no vendor either (T61.1): a limit that charged
      // for hits would punish exactly the calls that cost nothing.
      outcome: { notIn: ["REFUSED", "MEMORY_HIT"] },
    },
  });
}

/** How many calls the whole instance made since `since` — the rate-anomaly read. */
export function countUsageSince(since: Date): Promise<number> {
  return prisma.modelUsage.count({
    // Refusals and memory serves reached no vendor — see `countUsageForActor`.
    where: { createdAt: { gte: since }, outcome: { notIn: ["REFUSED", "MEMORY_HIT"] } },
  });
}
