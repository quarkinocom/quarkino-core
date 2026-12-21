import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { Prisma } from "../../src/generated/prisma/client.js";
import {
  createCase,
  appendCaseEvent,
  listCaseEvents,
  setCaseStatus,
} from "../../src/repositories/case/case.repository.js";
import { createCaseDocument } from "../../src/repositories/case/case-document.repository.js";
import {
  createUserNotification,
  countUnreadNotifications,
} from "../../src/repositories/notifications/user-notification.repository.js";
import {
  saveArticle,
  countSavedArticles,
} from "../../src/repositories/case/saved-article.repository.js";

// T22.1 — the case repositories + the GDPR cascade.

beforeEach(resetDatabase);

async function fixtures() {
  const user = await prisma.user.create({
    data: { email: `u-${Math.random()}@x.com`, role: "CUSTOMER" },
  });
  const type = await prisma.contentType.create({
    data: {
      key: `program-${Math.random().toString(36).slice(2)}`,
      name: "Program",
      kind: "COLLECTION",
    },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "Study visa",
      slug: `s-${Math.random().toString(36).slice(2)}`,
      status: "PUBLISHED",
      data: {},
    },
  });
  const asset = await prisma.asset.create({
    data: {
      kind: "RAW",
      storageKey: `k-${Math.random()}`,
      mimeType: "application/pdf",
      sizeBytes: 10,
      originalName: "passport.pdf",
      checksum: `c-${Math.random()}`,
    },
  });
  return { user, type, entry, asset };
}

/** No entitlement filter: these tests are about the edge, not the membership gate (F-055). */
const ANY_ENTITLEMENT = Prisma.sql`TRUE`;

describe("case repositories (T22.1)", () => {
  it("creates a case with a unique tracking code + records a timeline", async () => {
    const { user, type, entry } = await fixtures();
    const c = await createCase({
      organizationId: "org_root",
      userId: user.id,
      contentTypeId: type.id,
      entryId: entry.id,
      status: "draft",
      data: { foo: "bar" },
      trackingPrefix: "CASE",
    });
    expect(c.trackingCode).toMatch(/^CASE-/);
    expect(c.status).toBe("draft");

    await appendCaseEvent({ caseId: c.id, type: "created", toStatus: "draft", actorId: user.id });
    await setCaseStatus(c.id, "submitted", new Date());
    await appendCaseEvent({
      caseId: c.id,
      type: "submitted",
      fromStatus: "draft",
      toStatus: "submitted",
    });
    const events = await listCaseEvents(c.id);
    expect(events.map((e) => e.type)).toEqual(["submitted", "created"]); // newest-first
  });

  it("cascades every case-owned row when the user is deleted (GDPR)", async () => {
    const { user, type, entry, asset } = await fixtures();
    const c = await createCase({
      organizationId: "org_root",
      userId: user.id,
      contentTypeId: type.id,
      entryId: entry.id,
      status: "draft",
      data: {},
      trackingPrefix: "CASE",
    });
    await createCaseDocument({
      userId: user.id,
      caseId: c.id,
      type: "identity",
      assetId: asset.id,
    });
    await createUserNotification({ userId: user.id, kind: "case.created", title: "t", body: "b" });
    await saveArticle(user.id, entry.id);
    expect(await countUnreadNotifications(user.id)).toBe(1);
    expect(await countSavedArticles(user.id, ANY_ENTITLEMENT)).toBe(1);

    await prisma.user.delete({ where: { id: user.id } });

    expect(await prisma.case.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.caseDocument.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.userNotification.count({ where: { userId: user.id } })).toBe(0);
    // A saved article is a `favourite` relation since M44 T44.3b; the cascade
    // from `users` is what removes it, and that is what this line asserts.
    expect(await prisma.userRelation.count({ where: { userId: user.id } })).toBe(0);
    // cascading the case removed its events too
    expect(await prisma.caseEvent.count({ where: { caseId: c.id } })).toBe(0);
  });

  it("saveArticle is idempotent (a second save is a no-op)", async () => {
    const { user, entry } = await fixtures();
    await saveArticle(user.id, entry.id);
    await saveArticle(user.id, entry.id);
    expect(await countSavedArticles(user.id, ANY_ENTITLEMENT)).toBe(1);
  });
});
