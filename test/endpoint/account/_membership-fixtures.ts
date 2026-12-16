import type { FastifyInstance } from "fastify";
import type { InjectPayload, Response as InjectResponse } from "light-my-request";
import { prisma } from "../../helpers/db.js";

/**
 * The customer's own membership surface (M30 T30.121, #772).
 *
 * Mandates are seeded with Prisma here. Until #891 that was the only way to
 * reach the stored-card surface at all — `authoriseMandate` had no caller in
 * `src/` — and it is a deliberate choice now that a purchase creates one: these
 * fixtures build the STATE an endpoint scenario needs, and reaching it through
 * checkout would make every scenario depend on the settlement path.
 * `test/integration/membership-mandate-flow.test.ts` is where the real path is
 * driven, once.
 */

const uid = () => Math.random().toString(36).slice(2, 10);

export interface MandateOptions {
  brand?: string | null;
  last4?: string | null;
  status?: "ACTIVE" | "REVOKED" | "UNUSABLE";
  providerKey?: string;
  unusableReason?: string;
  /**
   * Both list endpoints order by `createdAt desc`, and `@default(now())` gives
   * two rows written in the same millisecond the same value — which makes the
   * order Postgres returns them in arbitrary. Any test asserting the ORDER must
   * set this explicitly; a sabotage run caught the tie resolving both ways.
   */
  createdAt?: Date;
}

export type PaymentCard = Awaited<ReturnType<typeof makeCard>>;

export async function makeCard(userId: string, options: MandateOptions = {}) {
  const revoked = options.status && options.status !== "ACTIVE";
  return prisma.paymentMandate.create({
    data: {
      userId,
      providerKey: options.providerKey ?? "fake",
      providerToken: `tok_${uid()}`,
      displayBrand: options.brand === undefined ? "visa" : options.brand,
      displayLast4: options.last4 === undefined ? "4242" : options.last4,
      ...(options.status ? { status: options.status } : {}),
      // A check constraint refuses any non-ACTIVE mandate with no revocation
      // time: a card that stopped working without a moment it stopped is a row
      // support cannot reason about.
      ...(revoked ? { revokedAt: new Date() } : {}),
      ...(options.unusableReason ? { unusableReason: options.unusableReason } : {}),
      ...(options.createdAt ? { createdAt: options.createdAt } : {}),
    },
  });
}

export async function makePlan(priceCents?: number) {
  const category = await prisma.membershipPlanCategory.create({
    data: { key: `cat-${uid()}`, name: "Tier" },
  });
  let productEntryId: string | undefined;
  if (priceCents !== undefined) {
    const contentType = await prisma.contentType.create({
      data: { key: `ct-${uid()}`, name: "Membership product", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: contentType.id,
        title: "Gold membership",
        slug: `gold-${uid()}`,
        status: "PUBLISHED",
        data: { price_cents: priceCents, currency: "EUR" },
      },
    });
    productEntryId = entry.id;
  }
  return prisma.membershipPlan.create({
    data: {
      key: `plan-${uid()}`,
      name: "Gold",
      categoryId: category.id,
      volumeType: "TIME",
      termUnit: "MONTH",
      termCount: 12,
      ...(productEntryId ? { productEntryId } : {}),
    },
  });
}

export interface MembershipOptions {
  status?: "PENDING" | "ACTIVE" | "EXPIRED" | "CANCELLED" | "SUSPENDED";
  startsAt?: Date;
  endsAt?: Date | null;
  graceEndsAt?: Date | null;
  cancelledAt?: Date | null;
  source?: "PURCHASED" | "GRANTED";
  autoRenew?: boolean;
  /** Attach a card. `false` leaves the membership with nothing to charge. */
  card?: false | PaymentCard;
  priceCents?: number;
  /** See {@link MandateOptions.createdAt} — the same tie, on the same ordering. */
  createdAt?: Date;
}

export async function makeMembership(userId: string, options: MembershipOptions = {}) {
  const plan = await makePlan(options.priceCents);
  const card = options.card === false ? null : options.card ? options.card : await makeCard(userId);
  const subscription = await prisma.subscription.create({
    data: {
      userId,
      planId: plan.id,
      planCategoryId: plan.categoryId,
      status: options.status ?? "ACTIVE",
      startsAt: options.startsAt ?? new Date("2026-01-01T00:00:00.000Z"),
      endsAt: options.endsAt === undefined ? new Date("2026-12-01T00:00:00.000Z") : options.endsAt,
      source: options.source ?? "PURCHASED",
      ...(options.source === "GRANTED" ? { grantReason: "comped for a launch event" } : {}),
      ...(options.graceEndsAt ? { graceEndsAt: options.graceEndsAt } : {}),
      ...(options.cancelledAt ? { cancelledAt: options.cancelledAt } : {}),
      ...(options.autoRenew ? { autoRenew: true } : {}),
      ...(card ? { mandateId: card.id } : {}),
      ...(options.createdAt ? { createdAt: options.createdAt } : {}),
    },
  });
  return { subscription, plan, card };
}

/** Yesterday and tomorrow, for the grace window. */
export const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000);

export const injectors = (app: FastifyInstance) => ({
  get: (url: string, cookie?: string): Promise<InjectResponse> =>
    app.inject({ method: "GET", url, ...(cookie ? { headers: { cookie } } : {}) }),
  post: (
    url: string,
    cookie: string | undefined,
    payload: InjectPayload,
  ): Promise<InjectResponse> =>
    app.inject({ method: "POST", url, ...(cookie ? { headers: { cookie } } : {}), payload }),
  del: (url: string, cookie?: string): Promise<InjectResponse> =>
    app.inject({ method: "DELETE", url, ...(cookie ? { headers: { cookie } } : {}) }),
});
