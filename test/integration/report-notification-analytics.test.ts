import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * Notification delivery analytics (M59 T59.6, #347).
 *
 * ## One fixture, because each AC is a way the same number goes wrong
 *
 * The suite builds one deliberately awkward set of deliveries — a message
 * opened once and clicked on three different links, one failure of each class,
 * a channel that cannot report opens at all, and an operator's test send — and
 * then asks it four questions. That is the point: a fixture without the repeat
 * tracking rows passes whichever implementation you wrote, including the one
 * that fans out, and the fan-out inflates in the flattering direction so
 * nobody reports it.
 */

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks(), { transactionalEmailQueue: { add: vi.fn() } });
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { buildApp } = await import("../../src/app.js");
const { runReport } = await import("../../src/services/reports/report.service.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { getReport } = await import("../../src/services/reports/registry.js");
const { CHANNEL_KINDS, CHANNEL_REPORTS_ENGAGEMENT } =
  await import("../../src/services/notifications/channels/kinds.js");

const KEY = "notifications.delivery_analytics";
const WINDOW = { from: "2026-03-01", to: "2026-03-31" };
const IN_WINDOW = "2026-03-10T09:00:00Z";

const uid = () => Math.random().toString(36).slice(2, 10);

let app: FastifyInstance;
let actor: { id: string; organizationId: string; grants: string[] };

async function delivery(opts: {
  eventKey?: string;
  kind?: "email" | "sms" | "push" | "inbox";
  type?: "EMAIL_SMTP" | "SMS_TWILIO" | "WEB_PUSH" | "INBOX";
  status?: "QUEUED" | "SENT" | "FAILED" | "SKIPPED";
  failureClass?: string | null;
  isTest?: boolean;
  at?: string;
}) {
  return prisma.notificationDelivery.create({
    data: {
      eventKey: opts.eventKey ?? "order.paid",
      channelType: opts.type ?? "EMAIL_SMTP",
      channelKind: opts.kind ?? "email",
      audience: "USER",
      recipient: `buyer-${uid()}@x.com`,
      status: opts.status ?? "SENT",
      ...(opts.failureClass !== undefined ? { failureClass: opts.failureClass } : {}),
      isTest: opts.isTest ?? false,
      createdAt: new Date(opts.at ?? IN_WINDOW),
    },
  });
}

function track(deliveryId: string, kind: "open" | "click", linkRef = "") {
  return prisma.notificationTrackingEvent.create({ data: { deliveryId, kind, linkRef } });
}

function run(opts: { as?: typeof actor; filters?: Record<string, unknown> } = {}) {
  return runReport(
    { key: KEY, ...WINDOW, filters: opts.filters ?? {}, refresh: "hard" },
    opts.as ?? actor,
  );
}

const row = (rows: Record<string, unknown>[], eventKey: string, channelKind: string) =>
  rows.find((r) => r.eventKey === eventKey && r.channelKind === channelKind)!;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "notifications");
  const user = await prisma.user.create({
    data: { email: `reporter-${uid()}@x.com`, role: "ADMIN" },
  });
  actor = {
    id: user.id,
    organizationId: ROOT_ORGANIZATION_ID,
    grants: ["notifications.report"],
  };
});

/** The awkward fixture, built once per case that needs the whole of it. */
async function awkward() {
  // An email that was read and whose reader clicked THREE different links.
  const read = await delivery({});
  await track(read.id, "open");
  await track(read.id, "click", "0");
  await track(read.id, "click", "1");
  await track(read.id, "click", "2");

  // A second email, opened only. The pixel was fetched once — the model's
  // unique key is what stops a proxy chain making it four.
  const glanced = await delivery({});
  await track(glanced.id, "open");

  // One email that nobody touched.
  await delivery({});

  // One failure of each class, plus one the provider never classified.
  await delivery({ status: "FAILED", failureClass: "retry_here" });
  await delivery({ status: "FAILED", failureClass: "retry_elsewhere" });
  await delivery({ status: "FAILED", failureClass: "terminal" });
  await delivery({ status: "FAILED", failureClass: null });

  // A channel that cannot report opens at all.
  await delivery({ kind: "sms", type: "SMS_TWILIO" });
  await delivery({ kind: "sms", type: "SMS_TWILIO", status: "FAILED", failureClass: "terminal" });

  // An operator testing a template.
  await delivery({ isTest: true });
  const testFailure = await delivery({ isTest: true, status: "FAILED", failureClass: "terminal" });
  await track(testFailure.id, "open");

  return { read, glanced };
}

describe("what the report answers (AC 1)", () => {
  it("returns sends, deliveries, failures and engagement per event and kind", async () => {
    await awkward();
    const result = await run();

    const email = row(result.rows, "order.paid", "email");
    // Seven email deliveries, not nine: the two test sends are not the shop
    // serving a customer (AC 5).
    expect(email).toMatchObject({
      sends: 7,
      delivered: 3,
      failed: 4,
      skipped: 0,
      queued: 0,
    });
    expect(row(result.rows, "order.paid", "sms")).toMatchObject({ sends: 2, delivered: 1 });
    expect(result.meta).toMatchObject({ totalSends: 9, totalFailed: 5 });
  });

  it("splits by event key as well as by channel", async () => {
    await delivery({ eventKey: "order.paid" });
    await delivery({ eventKey: "order.shipped" });
    const result = await run();
    expect(result.rows.map((r) => r.eventKey).sort()).toEqual(["order.paid", "order.shipped"]);
  });

  it("counts nothing outside the window", async () => {
    await delivery({ at: "2026-02-27T00:00:00Z" });
    await delivery({ at: "2026-04-02T00:00:00Z" });
    await delivery({});
    expect(row((await run()).rows, "order.paid", "email")).toMatchObject({ sends: 1 });
  });
});

describe("🔴 engagement is DISTINCT DELIVERIES (AC 2)", () => {
  it("counts one reader once however many links they clicked", async () => {
    await awkward();
    const email = row((await run()).rows, "order.paid", "email");

    // Two people opened, one of whom clicked. There are FIVE tracking rows
    // behind those two numbers, and a join that fans out would report four
    // clicks and five sends.
    expect(email.opened).toBe(2);
    expect(email.clicked).toBe(1);
  });

  it("does not let tracking rows inflate the send count", async () => {
    const read = await delivery({});
    await track(read.id, "click", "0");
    await track(read.id, "click", "1");
    await track(read.id, "click", "2");
    // One message, one send. This is the assertion the fan-out fails first, and
    // it fails in the flattering direction — which is why it needs asserting.
    expect(row((await run()).rows, "order.paid", "email")).toMatchObject({
      sends: 1,
      clicked: 1,
    });
  });

  it("rates opens over what the provider ACCEPTED, not over what was attempted", async () => {
    await awkward();
    const email = row((await run()).rows, "order.paid", "email");
    // Two of three accepted. Putting the four failures in the denominator would
    // turn a provider outage into a template problem.
    expect(email.openRatePercent).toBe(66.7);
  });

  it("ignores a test send's tracking rows too", async () => {
    // The fixture opens one of the test sends. If test sends were merely
    // excluded from the send count and not from the engagement aggregate, the
    // opens would exceed the deliveries.
    await awkward();
    const email = row((await run()).rows, "order.paid", "email");
    expect(email.opened).toBeLessThanOrEqual(email.delivered as number);
  });
});

describe("failures say what kind they were (AC 3)", () => {
  it("groups by failure class, including the ones nobody classified", async () => {
    await awkward();
    const email = row((await run()).rows, "order.paid", "email");
    // "12 failed" is not actionable; "9 invalid address, 3 provider timeout" is.
    expect(email).toMatchObject({
      failedRetryHere: 1,
      failedRetryElsewhere: 1,
      failedTerminal: 1,
      failedUnclassified: 1,
    });
    // The four add up to the total, so a class nobody thought of cannot go
    // missing between them.
    expect(
      (email.failedRetryHere as number) +
        (email.failedRetryElsewhere as number) +
        (email.failedTerminal as number) +
        (email.failedUnclassified as number),
    ).toBe(email.failed);
  });
});

describe("a channel that cannot report opens says so (AC 4)", () => {
  it("reads not_supported rather than zero", async () => {
    await awkward();
    const sms = row((await run()).rows, "order.paid", "sms");
    expect(sms).toMatchObject({ engagement: "not_supported" });
    // Not zero. A zero open rate on a channel with no open pixel is a number
    // somebody retires a channel over.
    expect(sms.opened).toBeNull();
    expect(sms.clicked).toBeNull();
    expect(sms.openRatePercent).toBeNull();

    // And a tracked channel with genuinely nothing to report says ZERO, which
    // is the other half of the distinction and the reason it is not inferred
    // from the absence of tracking rows.
    const quiet = row((await run()).rows, "order.paid", "email");
    expect(quiet.engagement).toBe("tracked");
  });

  it("declares the answer for every channel kind this build knows", () => {
    // A record rather than a set, so a NEW kind is a compile error rather than
    // a silent "cannot report opens" — or worse, a silent zero.
    for (const kind of CHANNEL_KINDS) {
      expect(CHANNEL_REPORTS_ENGAGEMENT[kind]).toBeTypeOf("boolean");
    }
    expect(CHANNEL_REPORTS_ENGAGEMENT.email).toBe(true);
  });

  it("reports zero, not not_supported, for a tracked channel nobody opened", async () => {
    await delivery({});
    const email = row((await run()).rows, "order.paid", "email");
    expect(email).toMatchObject({ engagement: "tracked", opened: 0, openRatePercent: 0 });
  });
});

describe("🔒 the report is about events, not people (AC 6)", () => {
  it("exposes no recipient column, and no personal column at all", () => {
    const def = getReport(KEY)!;
    const keys = def.columns.map((c) => c.key);
    // Structural, not a review note: `recipient` is an address or a phone
    // number, and no column here is one or could be used to rebuild one.
    expect(keys).not.toContain("recipient");
    for (const forbidden of ["recipient", "email", "phone", "userId", "user", "address"]) {
      expect(keys).not.toContain(forbidden);
    }
    expect(def.columns.some((c) => c.personal)).toBe(false);
    expect(def.personalColumnPermission).toBeUndefined();
  });

  it("refuses an actor without the report's own permission — as an unknown key would be", async () => {
    // Unscoped, so the permission check is the only gate there is.
    //
    // 🔴 And it answers with the catalogue's own 404 rather than a 403
    // (#998): the run endpoint must not name a key the list endpoint hides.
    // The premise is load-bearing now that the two refusals are identical — a
    // misspelt KEY would otherwise pass this test for the wrong reason.
    expect(getReport(KEY)).toBeDefined();
    await expect(run({ as: { ...actor, grants: ["orders.report"] } })).rejects.toMatchObject({
      statusCode: 404,
      messageKey: "report.unknown_report",
    });
  });
});

describe("filters", () => {
  it("narrows to one event and to one channel kind", async () => {
    await awkward();
    const onlySms = await run({ filters: { channelKind: "sms" } });
    expect(onlySms.rows.every((r) => r.channelKind === "sms")).toBe(true);

    const other = await delivery({ eventKey: "order.shipped" });
    void other;
    const onlyPaid = await run({ filters: { eventKey: "order.paid" } });
    expect(onlyPaid.rows.every((r) => r.eventKey === "order.paid")).toBe(true);
  });

  it("refuses a channel kind that is not one", async () => {
    await expect(run({ filters: { channelKind: "carrier-pigeon" } })).rejects.toBeTruthy();
  });
});
