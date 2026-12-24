import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { issueInvoiceForOrder } = await import("../../src/services/invoice/invoice.service.js");
const { eraseUserData } = await import("../../src/services/privacy/erasure.service.js");
const { runDeferredErasureSweep } =
  await import("../../src/services/privacy/deferred-erasure-sweep.service.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");

await composeFirstParty();

/**
 * The scheduled run of postponed erasures (B8). The cycle itself is held by
 * `deferred-erasure.test.ts`; this file holds what the schedule adds: that a
 * run carries out what is due and nothing else, that one request that cannot be
 * carried out neither stops the others nor goes unsaid, and that a second run
 * has nothing left to do.
 */
describe("the deferred-erasure sweep (B8)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedSellerIdentity();
    vi.clearAllMocks();
  });

  /** A person whose erasure was postponed by an invoice issued at `issuedAt`. */
  async function postponed(slug: string, issuedAt: Date) {
    const email = `${slug}@example.test`;
    const user = await prisma.user.create({ data: { email, firstName: slug, lastName: "Test" } });
    const order = await makeFiscalOrder({
      number: `ORD-${slug}`,
      userId: user.id,
      email,
      paidAt: issuedAt,
      lines: [{ title: "Tote", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 }],
    });
    const reloaded = await findOrderById(order.id);
    const document = await prisma.$transaction((tx) =>
      issueInvoiceForOrder(tx, reloaded!, { at: issuedAt, effectiveAt: issuedAt }),
    );
    await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: user.id, email, verifiedEmail: email }),
    );
    return { user, documentId: document!.id };
  }

  const LAPSED = new Date(Date.UTC(2037, 0, 2));
  const alerts = () =>
    notifyMock.notify.mock.calls.filter(([key]) => key === "ops.erasure_sweep.stuck");

  it("carries out what is due, leaves what is not, and is a no-op the second time", async () => {
    const due = await postponed("due", new Date(Date.UTC(2026, 4, 10)));
    const later = await postponed("later", new Date(Date.UTC(2030, 4, 10)));

    const first = await runDeferredErasureSweep(LAPSED);
    expect(first).toMatchObject({ due: 1, discharged: 1 });
    expect(await prisma.legalDocument.count({ where: { id: due.documentId } })).toBe(0);
    expect(await prisma.legalDocument.count({ where: { id: later.documentId } })).toBe(1);

    const second = await runDeferredErasureSweep(LAPSED);
    expect(second).toMatchObject({ due: 0, discharged: 0 });
    expect(alerts()).toHaveLength(0);
  });

  it("does not let one request that cannot be carried out stop the others, and alerts", async () => {
    const stuck = await postponed("stuck", new Date(Date.UTC(2026, 4, 10)));
    await postponed("fine", new Date(Date.UTC(2026, 5, 10)));
    // A document the database refuses to delete, as one a later record still
    // points at would be: a trigger on its lines that raises, for that document only.
    await prisma.$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION test_refuse_erasure() RETURNS trigger AS $$
       BEGIN
         IF OLD.document_id = '${stuck.documentId}' THEN RAISE EXCEPTION 'refused for the test'; END IF;
         RETURN OLD;
       END $$ LANGUAGE plpgsql`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER test_refuse_erasure BEFORE DELETE ON legal_document_lines
       FOR EACH ROW EXECUTE FUNCTION test_refuse_erasure()`,
    );

    try {
      const result = await runDeferredErasureSweep(LAPSED);

      expect(result).toMatchObject({ due: 2, discharged: 1 });
      expect(await prisma.legalDocument.count({ where: { id: stuck.documentId } })).toBe(1);
      const pending = await prisma.pendingErasure.findMany({ where: { dischargedAt: null } });
      expect(pending.map((row) => row.legalDocumentId)).toEqual([stuck.documentId]);
      expect(alerts()).toHaveLength(1);
      expect(alerts()[0]![1]).toMatchObject({ stuck: "1", due: "2", discharged: "1" });
      expect(alerts()[0]![2]).toMatchObject({ dedupeKey: "erasure-sweep-stuck:2037-01-02" });
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER test_refuse_erasure ON legal_document_lines`);
    }
  });
});
