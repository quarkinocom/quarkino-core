import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  consumeCaseDownloadToken,
  createCaseDownloadToken,
} from "../../src/repositories/case/case-download-token.repository.js";

/**
 * The single-use guarantee, pinned where it is the only guard (M30 T30.24).
 *
 * `GET /me/cases/{id}/documents/{docId}/download` is guarded twice: the service
 * reads the token and refuses an already-used one with a 410, and this function
 * flips `usedAt` in a single conditional statement. The endpoint suite cannot
 * separate them — removing either one alone leaves the 410 exactly where it
 * was, because the other answers.
 *
 * They are not equivalent. The early check is a check-then-act with a window
 * between the read and the write; the conditional update is atomic and is what
 * makes two simultaneous redemptions safe. So the endpoint test asserts the
 * BEHAVIOUR and this one asserts the MECHANISM that keeps the behaviour true
 * under load.
 *
 * Deterministically, not as a race. Two redemptions fired with `Promise.all`
 * would be red only sometimes on a broken build, which is a worse guard than
 * none: a suite that fails one run in five teaches people to re-run it. Calling
 * the function twice in sequence goes red the moment somebody widens the
 * `where`, every time.
 */

beforeEach(resetDatabase);

async function tokenRow(over: { usedAt?: Date } = {}) {
  const tag = Math.random().toString(36).slice(2, 10);
  const user = await prisma.user.create({
    data: { email: `u-${tag}@example.com`, role: "CUSTOMER" },
  });
  const type = await prisma.contentType.create({
    data: { key: `program-${tag}`, name: "Program", kind: "COLLECTION" },
  });
  const kase = await prisma.case.create({
    data: {
      userId: user.id,
      contentTypeId: type.id,
      status: "draft",
      trackingCode: `CASE-${tag}`,
      data: {},
    },
  });
  const asset = await prisma.asset.create({
    data: {
      kind: "RAW",
      storageKey: `k-${tag}`,
      mimeType: "application/pdf",
      sizeBytes: 10,
      originalName: "passport.pdf",
      checksum: `c-${tag}`,
    },
  });
  const document = await prisma.caseDocument.create({
    data: { userId: user.id, caseId: kase.id, type: "identity", assetId: asset.id },
  });
  const token = await createCaseDownloadToken({
    documentId: document.id,
    tokenHash: `hash-${tag}`,
    mintedById: user.id,
    requestIp: "203.0.113.10",
    expiresAt: new Date(Date.now() + 600_000),
  });
  if (over.usedAt) {
    await prisma.caseDownloadToken.update({
      where: { id: token.id },
      data: { usedAt: over.usedAt, usedIp: "198.51.100.1" },
    });
  }
  return token;
}

describe("consumeCaseDownloadToken — the statement is the single-use guarantee", () => {
  it("consumes an unused token once, and refuses the second call", async () => {
    const token = await tokenRow();

    expect(await consumeCaseDownloadToken(token.id, "203.0.113.10", token.mintedById!)).toBe(true);
    expect(
      await consumeCaseDownloadToken(token.id, "203.0.113.99", token.mintedById!),
      "the second caller must lose, whatever the service above did or did not check",
    ).toBe(false);
  });

  it("records who spent it — address and ACTOR — and a losing call overwrites neither", async () => {
    const token = await tokenRow();
    const other = await prisma.user.create({
      data: { email: `loser-${Math.random().toString(36).slice(2)}@example.test` },
    });
    await consumeCaseDownloadToken(token.id, "203.0.113.10", token.mintedById!);
    const spent = await prisma.caseDownloadToken.findUniqueOrThrow({ where: { id: token.id } });
    expect(spent.usedAt).not.toBeNull();
    expect(spent.usedIp).toBe("203.0.113.10");
    // #894 — the row says who took the bytes, not only from where. An identity
    // document downloaded by an address is not an attributable event.
    expect(spent.usedById).toBe(token.mintedById);

    await consumeCaseDownloadToken(token.id, "198.51.100.7", other.id);
    const after = await prisma.caseDownloadToken.findUniqueOrThrow({ where: { id: token.id } });
    expect(after.usedAt, "the first redemption is the one on the record").toEqual(spent.usedAt);
    expect(after.usedIp).toBe("203.0.113.10");
    expect(after.usedById, "and so is the actor on it").toBe(token.mintedById);
  });

  it("refuses a token another request already spent", async () => {
    const token = await tokenRow({ usedAt: new Date(Date.now() - 1000) });
    expect(await consumeCaseDownloadToken(token.id, "203.0.113.10", token.mintedById!)).toBe(false);
  });

  it("refuses an id no token has, rather than reporting a consumption", async () => {
    expect(await consumeCaseDownloadToken("cl00000000000000000000000", null, "nobody")).toBe(false);
  });
});
