import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import { expectError } from "../helpers/contract.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

describe("ugc admin CRM (T24.6)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  async function admin(adminRole: "SUPER_ADMIN" | "EDITOR" | "SUPPORT") {
    const u = await prisma.user.create({
      data: { email: `a-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
    });
    await giveSystemRole(u.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
    return { id: u.id, cookie: `access_token=${app.jwt.sign({ userId: u.id })}` };
  }

  async function pendingPost(over: { authorEmail?: string; displayActive?: boolean } = {}) {
    const type = await prisma.contentType.create({
      data: {
        key: `p-${Math.random().toString(36).slice(2)}`,
        name: "P",
        kind: "COLLECTION",
        config: { ugc: { enabled: true, displayActive: over.displayActive ?? true, maxDepth: 3 } },
      },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Bag",
        slug: `s-${Math.random().toString(36).slice(2)}`,
        status: "PUBLISHED",
        data: {},
      },
    });
    const post = await prisma.ugcPost.create({
      data: {
        kind: "COMMENT",
        entryId: entry.id,
        status: "PENDING",
        bodySource: "hello",
        bodyHtml: "<p>hello</p>",
        authorEmail: over.authorEmail ?? "author@x.com",
      },
    });
    return { type, entry, post };
  }

  it("a moderator approves a pending post → public + author notified + audited", async () => {
    const mod = await admin("SUPER_ADMIN");
    const { type, entry, post } = await pendingPost();

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/ugc/${post.id}/moderate`,
      headers: { cookie: mod.cookie },
      payload: { status: "APPROVED" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("APPROVED");
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "ugc.approved",
      expect.anything(),
      expect.anything(),
    );

    // now visible on the public read
    const pub = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/comments`,
    });
    expect(pub.json().total).toBe(1);

    const audit = await prisma.auditLog.findFirst({ where: { action: "ugc.moderated" } });
    expect(audit).not.toBeNull();
  });

  it("rejecting notifies the author with the rejection event", async () => {
    const mod = await admin("SUPPORT");
    const { post } = await pendingPost();
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/ugc/${post.id}/moderate`,
      headers: { cookie: mod.cookie },
      payload: { status: "REJECTED", note: "off-topic" },
    });
    expect(res.statusCode).toBe(200);
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "ugc.rejected",
      expect.objectContaining({ note: "off-topic" }),
      expect.anything(),
    );
  });

  it("an official admin reply is distinguished (isOfficial) and public", async () => {
    const mod = await admin("SUPER_ADMIN");
    const { type, entry, post } = await pendingPost();
    await app.inject({
      method: "PATCH",
      url: `/admin/ugc/${post.id}/moderate`,
      headers: { cookie: mod.cookie },
      payload: { status: "APPROVED" },
    });
    const reply = await app.inject({
      method: "POST",
      url: `/admin/ugc/${post.id}/reply`,
      headers: { cookie: mod.cookie },
      payload: { bodySource: "Thanks for the feedback!" },
    });
    expect(reply.statusCode).toBe(201);
    expect(reply.json().isOfficial).toBe(true);

    const pub = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/comments`,
    });
    const root = pub.json().items[0];
    expect(root.replies[0].isOfficial).toBe(true);
  });

  /** A chain of APPROVED comments under one entry, `levels` deep. */
  async function thread(entryId: string, levels: number) {
    let parentId: string | null = null;
    let rootId: string | null = null;
    let last!: { id: string };
    for (let depth = 1; depth <= levels; depth++) {
      last = await prisma.ugcPost.create({
        data: {
          kind: "COMMENT",
          entryId,
          status: "APPROVED",
          bodySource: `level ${depth}`,
          bodyHtml: `<p>level ${depth}</p>`,
          authorEmail: "author@x.com",
          ...(parentId ? { parentId, rootId } : {}),
        },
      });
      parentId = last.id;
      rootId ??= last.id;
    }
    return last;
  }

  it("refuses an official reply past maxDepth, naming the depth (#960)", async () => {
    const mod = await admin("SUPER_ADMIN");
    const { entry } = await pendingPost(); // the type is configured maxDepth: 3
    const deepest = await thread(entry.id, 3);
    vi.clearAllMocks();

    const reply = await app.inject({
      method: "POST",
      url: `/admin/ugc/${deepest.id}/reply`,
      headers: { cookie: mod.cookie },
      payload: { bodySource: "one level too far" },
    });

    /*
     * 🔴 §6.15 answer A. This used to be 201: the reply was stored APPROVED and
     * `isOfficial`, the public thread never rendered it, and the parent's author
     * was emailed about a reply nobody can see.
     */
    // The RENDERED message, which also proves the placeholder bound: an
    // unbound `{maxDepth}` reaching a reader is its own defect class here.
    const envelope = expectError(reply, 400, "BAD_REQUEST");
    expect(envelope.message).toContain("3");
    expect(envelope.message).not.toContain("{");

    // AC3 — the email and the visibility agree, because the refusal is above
    // the create and the notify is below it.
    expect(mockNotify.notify).not.toHaveBeenCalled();
    expect(await prisma.ugcPost.count({ where: { entryId: entry.id } })).toBe(4);
  });

  it("accepts an official reply one below the limit, and RENDERS it (#960 AC5)", async () => {
    const mod = await admin("SUPER_ADMIN");
    const { type, entry } = await pendingPost();
    const atTwo = await thread(entry.id, 2);

    const reply = await app.inject({
      method: "POST",
      url: `/admin/ugc/${atTwo.id}/reply`,
      headers: { cookie: mod.cookie },
      payload: { bodySource: "right at the limit" },
    });
    expect(reply.statusCode).toBe(201);

    /*
     * 🔴 Asserted by READING IT BACK from the public thread, not by the 201.
     * The whole defect was a write the renderer disagreed with, so a scenario
     * that stops at the status code cannot tell this fix from the bug.
     */
    const pub = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/comments`,
    });
    const third = pub.json().items[0]?.replies?.[0]?.replies?.[0];
    expect(third, "the accepted reply must be rendered").toBeTruthy();
    expect(third.isOfficial).toBe(true);
  });

  it("a type with no UGC block uses the documented default depth (#960 AC2)", async () => {
    const mod = await admin("SUPER_ADMIN");
    // No `config.ugc` at all — the fallback, not a configured 3.
    const type = await prisma.contentType.create({
      data: { key: `n-${Math.random().toString(36).slice(2)}`, name: "N", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Bag",
        slug: `s-${Math.random().toString(36).slice(2)}`,
        status: "PUBLISHED",
        data: {},
      },
    });
    const deepest = await thread(entry.id, 3);

    const reply = await app.inject({
      method: "POST",
      url: `/admin/ugc/${deepest.id}/reply`,
      headers: { cookie: mod.cookie },
      payload: { bodySource: "past the default" },
    });
    const envelope = expectError(reply, 400, "BAD_REQUEST");
    expect(envelope.message, "the DEFAULT depth, not a configured one").toContain("3");
  });

  it("lowering maxDepth hides existing replies but destroys nothing (#960 risk)", async () => {
    const { type, entry } = await pendingPost();
    await thread(entry.id, 3);
    const before = await prisma.ugcPost.count({ where: { entryId: entry.id } });

    await prisma.contentType.update({
      where: { id: type.id },
      data: { config: { ugc: { enabled: true, displayActive: true, maxDepth: 2 } } },
    });

    /*
     * The decision this records: the configuration is a RENDER limit as well as
     * a write limit, so lowering it stops showing the third level — and the
     * rows stay, so raising it back brings them out again. The alternative,
     * deleting or re-parenting them, would make a configuration change
     * destructive and is refused.
     */
    const pub = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/comments`,
    });
    expect(pub.json().items[0]?.replies?.[0]?.replies).toBeUndefined();
    expect(await prisma.ugcPost.count({ where: { entryId: entry.id } })).toBe(before);

    await prisma.contentType.update({
      where: { id: type.id },
      data: { config: { ugc: { enabled: true, displayActive: true, maxDepth: 3 } } },
    });
    const again = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/comments`,
    });
    expect(
      again.json().items[0]?.replies?.[0]?.replies?.[0],
      "raising it brings them back",
    ).toBeTruthy();
  });

  it("a non-ugc:manage admin is 403 everywhere", async () => {
    const editor = await admin("EDITOR");
    const { post } = await pendingPost();
    expect(
      (await app.inject({ method: "GET", url: "/admin/ugc", headers: { cookie: editor.cookie } }))
        .statusCode,
    ).toBe(403);
    const mod = await app.inject({
      method: "PATCH",
      url: `/admin/ugc/${post.id}/moderate`,
      headers: { cookie: editor.cookie },
      payload: { status: "APPROVED" },
    });
    expect(mod.statusCode).toBe(403);
  });

  it("bulk approve = partial success + suppressed per-author emails", async () => {
    const mod = await admin("SUPER_ADMIN");
    const a = await pendingPost();
    const b = await pendingPost();
    const res = await app.inject({
      method: "POST",
      url: "/admin/bulk/ugc",
      headers: { cookie: mod.cookie },
      payload: { action: "approve", ids: [a.post.id, b.post.id, "nonexistent"] },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.succeeded).toBe(2);
    expect(body.failed).toBe(1);
    expect(await prisma.ugcPost.count({ where: { status: "APPROVED" } })).toBe(2);
    // per-author approval emails are suppressed for a batch (D1)
    expect(mockNotify.notify).not.toHaveBeenCalledWith(
      "ugc.approved",
      expect.anything(),
      expect.anything(),
    );
  });

  it("nav exposes UGC items + badges only to a ugc:manage admin", async () => {
    const mod = await admin("SUPER_ADMIN");
    const editor = await admin("EDITOR");
    await pendingPost();

    const modNav = await app.inject({
      method: "GET",
      url: "/admin/navigation",
      headers: { cookie: mod.cookie },
    });
    expect(JSON.stringify(modNav.json())).toContain("engagement.ugc");

    const editorNav = await app.inject({
      method: "GET",
      url: "/admin/navigation",
      headers: { cookie: editor.cookie },
    });
    expect(JSON.stringify(editorNav.json())).not.toContain("engagement.ugc");
  });
});
