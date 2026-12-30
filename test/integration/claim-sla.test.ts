import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * The return queue's alarm (M51 T51.8a, #317).
 *
 * M40 gave the queue an age filter and nothing that looks at it, so an old
 * claim was visible to whoever thought to filter for it. The properties worth
 * testing are the ones that decide whether the alarm stays switched on:
 *
 *  - it does NOT re-fire every sweep (the test runs the sweep twice, which is
 *    what the acceptance criterion asks for and what a single run cannot show);
 *  - silence is a correct output, asserted over the calls for THIS event key
 *    rather than over a global count, because the send path writes rows for
 *    other reasons;
 *  - two sweeping workers alert once, raced against the claim rather than
 *    against two whole sweeps.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  notificationReminderQueue: { add: vi.fn(), upsertJobScheduler: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
  scheduleNotificationReminders: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { sweepClaimSla } = await import("../../src/services/order/claim/claim-sla.service.js");

// The states and reasons are named in words, and the words are the modules'.
await composeFirstParty();

const HOUR = 60 * 60 * 1000;

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  await seedClaimWorkflowForTest();
  await seedSellerIdentity();
  vi.clearAllMocks();
});

/** Every `claim.ageing` alert this sweep raised, in order. */
function ageingAlerts() {
  return notifyMock.notify.mock.calls
    .filter((call) => call[0] === "claim.ageing")
    .map((call) => call[1] as Record<string, string>);
}

/** Thresholds an owner configured on a state. */
async function watch(stateKey: string, minutes: number[]) {
  await prisma.claimState.update({
    where: { key: stateKey },
    data: { slaThresholdsMinutes: minutes },
  });
}

/** A claim sitting in `stateKey`, entered `hoursAgo` hours ago. */
async function agedClaim(stateKey: string, hoursAgo: number, number = "CLM-1") {
  const order = await makeFiscalOrder({
    number: `ORD-${number}`,
    email: "buyer@x.test",
    lines: [
      { title: "Piece", reference: "P-0", unitPriceMinor: 12200, netMinor: 10000, taxMinor: 2200 },
    ],
  });
  return prisma.claim.create({
    data: {
      claimNumber: number,
      orderId: order.id,
      email: "buyer@x.test",
      reasonKey: "withdrawal",
      stateKey,
      stateSince: new Date(Date.now() - hoursAgo * HOUR),
    },
  });
}

describe("what the sweep says, and what it does not (AC1, AC6)", () => {
  it("names the claim, its age, its state and its customer", async () => {
    await watch("raised", [24 * 60]);
    await agedClaim("raised", 30);

    const report = await sweepClaimSla();

    expect(report).toEqual({ alerted: 1, alreadyKnown: 0 });
    expect(ageingAlerts()).toEqual([
      {
        claimNumber: "CLM-1",
        stateName: expect.any(String) as unknown as string,
        ageHours: "30",
        customer: "buyer@x.test",
        reasonName: "Right of withdrawal",
      },
    ]);
  });

  it("says nothing at all when nothing is overdue (AC6)", async () => {
    await watch("raised", [24 * 60]);
    await agedClaim("raised", 2);

    expect(await sweepClaimSla()).toEqual({ alerted: 0, alreadyKnown: 0 });
    // The calls for THIS event key, not a global delivery count: the send path
    // writes rows for other reasons and a count would be measuring those.
    expect(ageingAlerts()).toEqual([]);
  });

  it("says nothing when no state has a threshold — silence is the default", async () => {
    await agedClaim("raised", 500);
    expect(await sweepClaimSla()).toEqual({ alerted: 0, alreadyKnown: 0 });
    expect(ageingAlerts()).toEqual([]);
  });
});

describe("🔒 it does not re-fire (AC2)", () => {
  it("alerts once and stays quiet on the next sweep", async () => {
    await watch("raised", [24 * 60]);
    await agedClaim("raised", 30);

    const first = await sweepClaimSla();
    const second = await sweepClaimSla();

    expect(first).toEqual({ alerted: 1, alreadyKnown: 0 });
    // The second sweep SEES it and says nothing, which is the difference
    // between a guard and a filter — the claim is still overdue.
    expect(second).toEqual({ alerted: 0, alreadyKnown: 1 });
    expect(ageingAlerts()).toHaveLength(1);
  });

  it("fires again at the NEXT escalation threshold, and only then", async () => {
    await watch("raised", [24 * 60, 72 * 60]);
    const claim = await agedClaim("raised", 30);

    await sweepClaimSla();
    // Still past the first threshold, not yet past the second.
    await sweepClaimSla(new Date(Date.now() + 24 * HOUR));
    // Past the second.
    await sweepClaimSla(new Date(Date.now() + 60 * HOUR));

    const rows = await prisma.claimAgeingAlert.findMany({
      where: { claimId: claim.id },
      orderBy: { thresholdMinutes: "asc" },
    });
    expect(rows.map((row) => row.thresholdMinutes)).toEqual([24 * 60, 72 * 60]);
    expect(ageingAlerts()).toHaveLength(2);
  });

  it("announces the HIGHEST threshold a claim has already crossed", async () => {
    // Four days overdue on a one-day threshold arrives as four days, not as a
    // one-day alert that then has to escalate one sweep at a time.
    await watch("raised", [24 * 60, 72 * 60]);
    await agedClaim("raised", 96);

    await sweepClaimSla();

    const rows = await prisma.claimAgeingAlert.findMany();
    expect(rows.map((row) => row.thresholdMinutes)).toEqual([72 * 60]);
  });
});

describe("🔒 terminal is read, not compared (AC4)", () => {
  it("never alerts on a claim that has finished, however old", async () => {
    await watch("raised", [60]);
    // `finalised` is terminal in the seeded workflow. Configuring a threshold on
    // it is the mistake this guards: the sweep must refuse it on the FLAG.
    await watch("finalised", [60]);
    await agedClaim("finalised", 1000);

    expect(await sweepClaimSla()).toEqual({ alerted: 0, alreadyKnown: 0 });
    expect(ageingAlerts()).toEqual([]);
  });
});

describe("🔒 two workers alert once (AC5)", () => {
  it("lets exactly one of two concurrent claims through", async () => {
    await watch("raised", [24 * 60]);
    const claim = await agedClaim("raised", 30);

    // Raced against the CLAIM rather than against two whole sweeps: two
    // sweeps under Promise.all would each do several queries first and
    // serialise on the pool, which passes whether or not the claim works.
    const insert = () =>
      prisma.claimAgeingAlert
        .create({
          data: {
            claimId: claim.id,
            stateKey: "raised",
            reasonKey: "withdrawal",
            thresholdMinutes: 24 * 60,
            ageMinutes: 1800,
          },
        })
        .then(() => true)
        .catch(() => false);

    const [a, b] = await Promise.all([insert(), insert()]);
    expect([a, b].filter(Boolean)).toHaveLength(1);

    // And the sweep that follows sees the recorded threshold and stays quiet.
    expect(await sweepClaimSla()).toEqual({ alerted: 0, alreadyKnown: 1 });
  });
});

describe("the ageing is recorded, not only alerted on (AC8)", () => {
  it("keeps the state, the reason and the age it actually reached", async () => {
    await watch("raised", [24 * 60]);
    await agedClaim("raised", 30);

    await sweepClaimSla();

    const [row] = await prisma.claimAgeingAlert.findMany();
    expect({
      stateKey: row!.stateKey,
      reasonKey: row!.reasonKey,
      thresholdMinutes: row!.thresholdMinutes,
      // The age it REACHED, which is not the threshold — the difference is how
      // late the sweep noticed.
      overdueBy: row!.ageMinutes - row!.thresholdMinutes,
    }).toEqual({
      stateKey: "raised",
      reasonKey: "withdrawal",
      thresholdMinutes: 1440,
      overdueBy: 360,
    });
  });
});
