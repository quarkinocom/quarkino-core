import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { issueInvoiceForOrder } = await import("../../src/services/invoice/invoice.service.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");
const { eraseUserData } = await import("../../src/services/privacy/erasure.service.js");
const { personalData } = await import("../../src/services/privacy/personal-data.js");
const { retentionPolicy, retainedModels } = await import("../../src/services/retention/policy.js");
const { purgeJobs } = await import("../../src/services/retention/registry.js");
const {
  getLegalDocumentRetentionYears,
  LEGAL_DOCUMENT_RETENTION_YEARS_KEY,
  DEFAULT_LEGAL_DOCUMENT_RETENTION_YEARS,
} = await import("../../src/services/settings/legal-settings.js");
const { allocateNumber, raiseSeriesFloor } =
  await import("../../src/services/numbering/numbering.service.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Retention, erasure and the migration of historical numbers (M40 T40.4c).
 *
 * The conflict this file settles is real rather than theoretical, and the
 * ten-year period is what makes it so: a customer who asks to be forgotten in
 * year two has an invoice that must survive eight more. So the exemption is
 * DECLARED — `erase: "retain"` with the legal-obligation reason on the record —
 * and the deliverable is the test that actually runs an erasure against a
 * customer who has invoices, not the classification.
 */
describe("fiscal retention and erasure (M40 T40.4c)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedSellerIdentity();
  });

  async function customerWithInvoice() {
    const user = await prisma.user.create({
      data: {
        email: "giulia@example.test",
        firstName: "Giulia",
        lastName: "Rossi",
        marketingConsent: true,
      },
    });
    const order = await makeFiscalOrder({
      number: "ORD-5001",
      userId: user.id,
      email: "giulia@example.test",
      lines: [{ title: "Nero Tote", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 }],
    });
    const reloaded = await findOrderById(order.id);
    const document = await prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded!));
    return { user, order, document: document! };
  }

  // --- the deliverable: an erasure against a customer who has invoices -------

  it("leaves the invoice standing when the customer asks to be erased", async () => {
    const { user, document } = await customerWithInvoice();

    await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: user.id, email: user.email, verifiedEmail: user.email }),
    );

    const after = await prisma.legalDocument.findUniqueOrThrow({
      where: { id: document.id },
      include: { lines: true },
    });
    // Every mandatory field the statute asked for is still there. Art. 226(5)
    // requires the customer's name and address; a document without them is not
    // a document that satisfies the statute it was issued under.
    expect(after.buyerName).toBe("Giulia Rossi");
    expect(after.buyerAddress).toBe("Corso Buenos Aires 33");
    expect(after.buyerEmail).toBe("giulia@example.test");
    expect(after.lines).toHaveLength(1);
  });

  it("clears the erasable columns elsewhere in the same run", async () => {
    const { user } = await customerWithInvoice();

    await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: user.id, email: user.email, verifiedEmail: user.email }),
    );

    const scrubbed = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    // The account becomes a tombstone: the row survives so retained records
    // have something to point at, and nothing that identifies or reaches the
    // person survives on it.
    expect(scrubbed.firstName).toBeNull();
    expect(scrubbed.lastName).toBeNull();
    expect(scrubbed.email).not.toBe("giulia@example.test");
    expect(scrubbed.marketingConsent).toBe(false);
  });

  it("does not error on a customer who has invoices", async () => {
    const { user } = await customerWithInvoice();
    // The failure mode worth naming: `LegalDocument` is immutable at the
    // database level, so an erasure that tried to scrub it would throw and take
    // the whole run down — leaving the person's OTHER data un-erased. `retain`
    // is what keeps the run clean, and this asserts it rather than assuming it.
    const report = await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: user.id, email: user.email, verifiedEmail: user.email }),
    );
    expect(report.touched).not.toHaveProperty("LegalDocument");
    expect(report.touched).not.toHaveProperty("LegalDocumentLine");
  });

  it("declares the exemption rather than leaving it to a path that forgot to look", () => {
    const document = personalData().LegalDocument;
    const line = personalData().LegalDocumentLine;

    // "Not personal data" and "personal data retained by legal obligation" are
    // very different claims, and only the second is true here. Filing it as the
    // first would be a silent exemption nobody reviewed.
    expect(document).toMatchObject({ holds: "personal", erase: "retain" });
    expect(line).toMatchObject({ holds: "personal", erase: "retain" });
    // A refusal without a reason is indistinguishable from an oversight.
    expect(document && "reason" in document ? document.reason : "").toMatch(/legal retention/i);
  });

  // --- AC3: no purge job can reach a retained document ----------------------

  it("classifies fiscal documents as retained, so no clock deletes one", () => {
    expect(retentionPolicy().LegalDocument).toMatchObject({ class: "retained" });
    expect(retentionPolicy().LegalDocumentLine).toMatchObject({ class: "retained" });
    expect(retentionPolicy().NumberingSeries).toMatchObject({ class: "retained" });
    expect(retentionPolicy().NumberVoid).toMatchObject({ class: "retained" });
    expect(retainedModels()).toEqual(expect.arrayContaining(["LegalDocument", "NumberVoid"]));
  });

  it("has no purge job that could reach one, and could not acquire one", () => {
    const targeted = purgeJobs().map((job) => job.model);
    for (const model of ["LegalDocument", "LegalDocumentLine", "NumberingSeries", "NumberVoid"]) {
      expect(targeted).not.toContain(model);
    }
    // Stronger than "there is no such job today": the registry refuses one at
    // MODULE LOAD, so a future job on a retained table fails the boot rather
    // than the first scheduled run, in production, after the rows are gone.
    expect(purgeJobs().length).toBeGreaterThan(0);
  });

  it("survives an aggressive sweep of every purgeable window", async () => {
    const { document } = await customerWithInvoice();
    // The most aggressive policy anybody could configure: delete everything
    // every registered job may delete, with no window at all.
    for (const job of purgeJobs()) {
      const delegates = prisma as unknown as Record<
        string,
        { deleteMany(args: { where: unknown }): Promise<{ count: number }> }
      >;
      const delegate = delegates[job.model.charAt(0).toLowerCase() + job.model.slice(1)]!;
      await delegate.deleteMany({ where: {} });
    }
    expect(await prisma.legalDocument.count({ where: { id: document.id } })).toBe(1);
  });

  // --- the retention period is configuration, with its reasoning -------------

  it("keeps fiscal documents for ten years, as a setting", async () => {
    expect(DEFAULT_LEGAL_DOCUMENT_RETENTION_YEARS).toBe(10);
    expect(await getLegalDocumentRetentionYears()).toBe(10);
  });

  it("reads a jurisdiction's own period from configuration, not from code", async () => {
    await prisma.setting.upsert({
      where: { key: LEGAL_DOCUMENT_RETENTION_YEARS_KEY },
      update: { value: 7 },
      create: {
        key: LEGAL_DOCUMENT_RETENTION_YEARS_KEY,
        value: 7,
        group: "legal",
        type: "NUMBER",
        label: "retention",
      },
    });
    expect(await getLegalDocumentRetentionYears()).toBe(7);
  });

  it("falls back to the statutory default rather than to zero on an unreadable value", async () => {
    await prisma.setting.upsert({
      where: { key: LEGAL_DOCUMENT_RETENTION_YEARS_KEY },
      update: { value: "not a number" },
      create: {
        key: LEGAL_DOCUMENT_RETENTION_YEARS_KEY,
        value: "not a number",
        group: "legal",
        type: "NUMBER",
        label: "retention",
      },
    });
    // A shorter period than the statute allows is a compliance failure that
    // looks like a saving.
    expect(await getLegalDocumentRetentionYears()).toBe(10);
  });
});

describe("migrating historical numbers into the series (M40 T40.4c)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedSellerIdentity();
  });

  /**
   * The migration's body, run against rows a test controls.
   *
   * The migration itself runs once at deploy time against whatever history the
   * instance has, so exercising it means replaying its statement — which is
   * what `raiseSeriesFloor` is, factored out so both the migration's intent and
   * this test go through one implementation.
   */
  async function placeHistoricalNumbers(): Promise<void> {
    const rows = await prisma.$queryRaw<{ period: string; highest: number }[]>`
      SELECT substring(invoice_number FROM '^INV-(\\d{4})-\\d+$') AS period,
             MAX(substring(invoice_number FROM '^INV-\\d{4}-(\\d+)$')::INTEGER) AS highest
        FROM orders
       WHERE invoice_number ~ '^INV-\\d{4}-\\d+$'
       GROUP BY 1
       ORDER BY 1 DESC
       LIMIT 1
    `;
    const latest = rows[0];
    if (!latest) return;
    await prisma.$transaction((tx) =>
      raiseSeriesFloor(tx, "invoice", latest.period, latest.highest),
    );
  }

  async function historicalOrder(number: string, invoiceNumber: string) {
    const order = await makeFiscalOrder({
      number,
      lines: [{ title: "Piece", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 }],
    });
    await prisma.order.update({ where: { id: order.id }, data: { invoiceNumber } });
    return order;
  }

  // --- AC1: nothing is renumbered -------------------------------------------

  it("leaves every existing invoice number exactly as issued", async () => {
    await historicalOrder("ORD-6001", "INV-2026-000001");
    await historicalOrder("ORD-6002", "INV-2026-000002");
    await historicalOrder("ORD-6003", "INV-2026-000017");

    await placeHistoricalNumbers();

    const numbers = (
      await prisma.order.findMany({
        where: { invoiceNumber: { not: null } },
        select: { invoiceNumber: true },
        orderBy: { invoiceNumber: "asc" },
      })
    ).map((row) => row.invoiceNumber);
    // Renumbering a historical document is never acceptable. The migration is
    // strictly additive and this is the assertion that proves it.
    expect(numbers).toEqual(["INV-2026-000001", "INV-2026-000002", "INV-2026-000017"]);
  });

  // --- AC2: the next allocation continues past history ----------------------

  it("continues past the highest existing number rather than colliding with it", async () => {
    await historicalOrder("ORD-6101", "INV-2026-000017");
    await placeHistoricalNumbers();

    const next = await prisma.$transaction((tx) =>
      allocateNumber(tx, "invoice", new Date(Date.UTC(2026, 6, 1))),
    );
    expect(next.formatted).toBe("INV-2026-000018");
  });

  it("takes the highest number, not the most recent row", async () => {
    // Rows arrive in whatever order the history has them; the floor is a
    // maximum, and reading it as "the last one inserted" is how a collision
    // gets introduced by a migration meant to prevent one.
    await historicalOrder("ORD-6201", "INV-2026-000042");
    await historicalOrder("ORD-6202", "INV-2026-000007");
    await placeHistoricalNumbers();

    const next = await prisma.$transaction((tx) =>
      allocateNumber(tx, "invoice", new Date(Date.UTC(2026, 6, 1))),
    );
    expect(next.number).toBe(43);
  });

  it("lands on the latest period history reached, so the first new document is not refused", async () => {
    await historicalOrder("ORD-6301", "INV-2025-000090");
    await historicalOrder("ORD-6302", "INV-2026-000004");
    await placeHistoricalNumbers();

    const series = await prisma.numberingSeries.findUniqueOrThrow({ where: { key: "invoice" } });
    expect(series.periodKey).toBe("2026");
    expect(series.currentValue).toBe(4);
  });

  // --- AC4: idempotent -------------------------------------------------------

  it("produces an identical result when run twice", async () => {
    await historicalOrder("ORD-6401", "INV-2026-000017");

    await placeHistoricalNumbers();
    const once = await prisma.numberingSeries.findUniqueOrThrow({ where: { key: "invoice" } });
    await placeHistoricalNumbers();
    const twice = await prisma.numberingSeries.findUniqueOrThrow({ where: { key: "invoice" } });

    expect(twice.currentValue).toBe(once.currentValue);
    expect(twice.periodKey).toBe(once.periodKey);
  });

  it("does nothing at all on an instance with no history", async () => {
    await placeHistoricalNumbers();
    const series = await prisma.numberingSeries.findUniqueOrThrow({ where: { key: "invoice" } });
    expect(series.currentValue).toBe(0);
  });

  // --- the closed-period guard ----------------------------------------------

  it("refuses to allocate into a period the series has already moved past", async () => {
    await historicalOrder("ORD-6501", "INV-2026-000004");
    await placeHistoricalNumbers();

    // Without this guard the allocation would reset the counter to 1 and set the
    // series back to 2025 — so the next 2026 document would restart at 1 and
    // collide with numbers already issued. A duplicate fiscal number is the one
    // failure worse than a gap.
    await expect(
      prisma.$transaction((tx) => allocateNumber(tx, "invoice", new Date(Date.UTC(2025, 5, 1)))),
    ).rejects.toMatchObject({ messageKey: "numbering.period_closed" });

    const series = await prisma.numberingSeries.findUniqueOrThrow({ where: { key: "invoice" } });
    expect(series.periodKey).toBe("2026");
    expect(series.currentValue).toBe(4);
  });

  it("still moves forward into a later period", async () => {
    await historicalOrder("ORD-6601", "INV-2026-000004");
    await placeHistoricalNumbers();

    const next = await prisma.$transaction((tx) =>
      allocateNumber(tx, "invoice", new Date(Date.UTC(2027, 0, 3))),
    );
    expect(next.formatted).toBe("INV-2027-000001");
  });
});
