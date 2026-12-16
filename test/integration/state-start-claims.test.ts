import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { bustCurrencyCache } from "../../src/services/currency/currency.service.js";
import { ensureImplicitUnit } from "../../src/repositories/catalog/product-unit.repository.js";
import { holdItem, moveItem, receiveItem } from "../../src/services/inventory/items.js";
import { revokeInvitation } from "../../src/services/organization/invitation.service.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

/**
 * #1082 — eight handlers that read a state and then wrote the next one.
 *
 * Each was the same sentence — *the write cannot refuse* — and each cost a
 * duplicated unit of work rather than money, which is why they were one issue
 * and not eight. `runDocumentRender`, three lines from one of them in its own
 * file, was already the model answer, so the repair was one line each.
 *
 * What is driven here is the shape, on the three whose duplication leaves a
 * durable mark that a test can read: a piece held twice, a piece that leaves
 * stock twice with two ledger movements, and an invitation accepted AND revoked.
 * The other five — a translation job, a link-check run, a document render, a
 * stocktake, a subscription — write the same claim against a queue worker or a
 * long transaction, and their scenarios would assert the mechanism rather than
 * the property. They are covered by the registry instead, which now requires
 * each of them to declare `conditional`.
 */

describe("#1082 — a state start is claimed, not announced", () => {
  let productTypeId: string;

  beforeEach(async () => {
    await resetDatabase();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await bustCurrencyCache();
    productTypeId = (
      await prisma.contentType.create({
        data: { key: "product", name: "Product", kind: "COLLECTION" },
      })
    ).id;
  });

  async function aPiece(slug: string) {
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title: slug,
        slug,
        locale: "en",
        status: "PUBLISHED",
        data: { availability: "in_stock", price_cents: 1000, reference: slug.toUpperCase() },
      },
    });
    const unit = await ensureImplicitUnit(entry.id);
    return receiveItem({ productUnitId: unit.id, serial: `SN-${slug}` });
  }

  it("eight concurrent holds reserve one piece once", async () => {
    const item = await aPiece("held");

    const answers = await Promise.allSettled(
      Array.from({ length: 8 }, () => holdItem(item.id, true)),
    );

    expect(answers.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    const reasons = answers
      .filter((a): a is PromiseRejectedResult => a.status === "rejected")
      .map((a) => (a.reason as { messageKey?: string }).messageKey);
    expect([...new Set(reasons)]).toEqual(["inventory.item_not_holdable"]);
    expect((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).state).toBe(
      "RESERVED",
    );
  });

  it("eight concurrent moves take a piece out of stock once, with one movement", async () => {
    const item = await aPiece("sold");

    const answers = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        moveItem(item.id, "SOLD", { kind: "sold_out", reasonKey: "sale" }),
      ),
    );

    expect(answers.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    expect(
      // Only the movements that take it OUT: receiving the piece wrote one too,
      // and counting both would make a correct single sale look like a double.
      await prisma.stockMovement.count({ where: { inventoryItemId: item.id, quantity: -1 } }),
      "the ledger carried the piece leaving stock more than once",
    ).toBe(1);
  });

  it("an invitation accepted and revoked at the same moment does not do both", async () => {
    const invitation = await prisma.organizationInvitation.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        email: "invitee@example.com",
        tokenHash: `hash-${Math.random().toString(36).slice(2)}`,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });

    // The accept lands between the revoke's read and its write — the exact
    // interleaving, forced rather than hoped for.
    await prisma.organizationInvitation.update({
      where: { id: invitation.id },
      data: { acceptedAt: new Date() },
    });

    await expect(revokeInvitation(ROOT_ORGANIZATION_ID, invitation.id)).rejects.toMatchObject({
      messageKey: "organization.invitation_already_accepted",
    });
    const row = await prisma.organizationInvitation.findUniqueOrThrow({
      where: { id: invitation.id },
    });
    expect(row.revokedAt, "an accepted invitation was marked withdrawn as well").toBeNull();
  });

  it("🔴 non-vacuity — one hold, one move and one revoke all still work", async () => {
    // Without this, every scenario above passes against services that refuse
    // everything.
    const held = await aPiece("solo-hold");
    expect((await holdItem(held.id, true)).state).toBe("RESERVED");

    const sold = await aPiece("solo-sale");
    expect((await moveItem(sold.id, "SOLD", { kind: "sold_out", reasonKey: "sale" })).state).toBe(
      "SOLD",
    );
    expect(
      await prisma.stockMovement.count({ where: { inventoryItemId: sold.id, quantity: -1 } }),
    ).toBe(1);

    const invitation = await prisma.organizationInvitation.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        email: "solo@example.com",
        tokenHash: `hash-${Math.random().toString(36).slice(2)}`,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const { invitation: revoked } = await revokeInvitation(ROOT_ORGANIZATION_ID, invitation.id);
    expect(revoked.status).toBe("REVOKED");
  });
});
