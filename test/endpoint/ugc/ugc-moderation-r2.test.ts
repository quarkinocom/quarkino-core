import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { invalidateUser } from "../../../src/services/authz/capability-resolver.js";

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);
const pageCache = vi.hoisted(() => ({ busted: [] as string[] }));
vi.mock("../../../src/services/content/content-page.service.js", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../../../src/services/content/content-page.service.js")>();
  return {
    ...real,
    bustContentPagesForEntry: async (entryId: string) => {
      pageCache.busted.push(entryId);
      return real.bustContentPagesForEntry(entryId);
    },
  };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { addReport } = await import("../../../src/repositories/ugc/ugc-report.repository.js");

/** Round 2 of user posts and moderation (#15): F-436 to F-442. */
let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  pageCache.busted.length = 0;
});

const uid = () => Math.random().toString(36).slice(2, 10);
let ipn = 0;
const ip = () => `10.88.${(ipn += 1) % 250}.${Math.floor(Math.random() * 250)}`;

async function ugcEntry(
  over: { organizationId?: string; moderation?: "auto" | "manual"; maxDepth?: number } = {},
) {
  const type = await prisma.contentType.create({
    data: {
      key: `t${uid()}`,
      name: "T",
      kind: "COLLECTION",
      config: {
        ugc: {
          enabled: true,
          displayActive: true,
          maxDepth: over.maxDepth ?? 3,
          moderation: over.moderation ?? "manual",
          editWindowMinutes: 30,
          allowGuests: true,
          allowUserReplies: true,
        },
      },
    },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      ...(over.organizationId ? { organizationId: over.organizationId } : {}),
      title: "Bag",
      slug: `s${uid()}`,
      urlEncode: `u${uid()}`,
      status: "PUBLISHED",
      data: {},
    },
  });
  return { type, entry, comments: `/content/${type.key}/${entry.slug}/comments` };
}

const postOn = (entryId: string, over: Record<string, unknown> = {}) =>
  prisma.ugcPost.create({
    data: {
      kind: "COMMENT",
      entryId,
      status: "PENDING",
      bodySource: "hello",
      bodyHtml: "<p>hello</p>",
      authorName: "Ada",
      authorEmail: `ada-${uid()}@x.test`,
      ...over,
    } as never,
  });

const moderate = (cookie: string, id: string, status: string) =>
  app.inject({
    method: "PATCH",
    url: `/admin/ugc/${id}/moderate`,
    headers: { cookie },
    payload: { status },
  });

const noticeKeys = (event: string) =>
  notifyMock.notify.mock.calls.filter((c) => c[0] === event).map((c) => c[2].dedupeKey as string);

describe("PATCH /admin/ugc/{id}/moderate — F-436: the author is told the final decision", () => {
  it("🔴 F-436: approve, reject, approve is three notices with three keys", async () => {
    const mod = await asAdmin(app, ["ugc:manage"]);
    const { entry } = await ugcEntry();
    const post = await postOn(entry.id);
    for (const status of ["APPROVED", "REJECTED", "APPROVED"]) {
      expect((await moderate(mod.cookie, post.id, status)).statusCode).toBe(200);
      // The key carries the decision's own moment; two decisions in one
      // millisecond would share it.
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const approved = noticeKeys("ugc.approved");
    expect(approved).toHaveLength(2);
    expect(new Set(approved).size, "the last word is a notice of its own").toBe(2);
    expect(noticeKeys("ugc.rejected")).toHaveLength(1);
  });

  it("🔴 #349: a spam verdict is told to nobody; a rejection after it is", async () => {
    const mod = await asAdmin(app, ["ugc:manage"]);
    const { entry } = await ugcEntry();
    const post = await postOn(entry.id);
    expect((await moderate(mod.cookie, post.id, "SPAM")).json()).toBeTruthy();
    expect((await prisma.ugcPost.findUniqueOrThrow({ where: { id: post.id } })).status).toBe(
      "SPAM",
    );
    expect(notifyMock.notify.mock.calls.map((c) => c[0] as string)).not.toContain("ugc.rejected");
    await moderate(mod.cookie, post.id, "REJECTED");
    expect(noticeKeys("ugc.rejected")).toHaveLength(1);
  });

  it("a repeated approval is not a second notice", async () => {
    const mod = await asAdmin(app, ["ugc:manage"]);
    const { entry } = await ugcEntry();
    const post = await postOn(entry.id);
    await moderate(mod.cookie, post.id, "APPROVED");
    await moderate(mod.cookie, post.id, "APPROVED");
    expect(noticeKeys("ugc.approved")).toHaveLength(1);
  });

  it("🔴 F-436: a profile approved a second time is told again", async () => {
    const mod = await asAdmin(app, ["ugc:manage"]);
    const owner = await asUser(app);
    await prisma.publicProfile.create({
      data: { userId: owner.id, handle: `h-${uid()}`, isPublic: true },
    });
    const decide = (status: string) =>
      app.inject({
        method: "PATCH",
        url: `/admin/ugc/profiles/${owner.id}/moderate`,
        headers: { cookie: mod.cookie },
        payload: { status },
      });
    expect((await decide("APPROVED")).statusCode).toBe(200);
    // Every edit returns the profile to the queue.
    await prisma.publicProfile.update({
      where: { userId: owner.id },
      data: { profileStatus: "PENDING" },
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await decide("APPROVED")).statusCode).toBe(200);
    const keys = noticeKeys("profile.approved");
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
  });
});

describe("reports — F-437, F-439", () => {
  it("🔴 F-437: approving a reported post resolves its reports, and the badge drops to zero", async () => {
    const mod = await asAdmin(app, ["ugc:manage"]);
    const { entry } = await ugcEntry();
    const post = await postOn(entry.id, { status: "APPROVED" });
    for (let i = 0; i < 2; i += 1) {
      await addReport(post.id, (await asUser(app)).id, "rude");
    }
    expect((await prisma.ugcPost.findUniqueOrThrow({ where: { id: post.id } })).reportCount).toBe(
      2,
    );
    expect((await moderate(mod.cookie, post.id, "APPROVED")).statusCode).toBe(200);

    const after = await prisma.ugcPost.findUniqueOrThrow({ where: { id: post.id } });
    expect(after.reportCount, "nothing open is left to count").toBe(0);
    const queue = await app.inject({
      method: "GET",
      url: "/admin/ugc?reportedOnly=true",
      headers: { cookie: mod.cookie },
    });
    expect(queue.json().total).toBe(0);
    // One more report is one open report, not three.
    const { post: again } = await addReport(post.id, (await asUser(app)).id, "again");
    expect(again.reportCount).toBe(1);
  });

  it("🔴 F-439: holding a reported post refreshes the composed page", async () => {
    const { entry } = await ugcEntry({ moderation: "auto" });
    await prisma.setting.create({
      data: {
        key: "ugc_report_threshold",
        group: "ugc",
        label: "Reports before a hold",
        type: "NUMBER",
        value: 1,
      },
    });
    const post = await postOn(entry.id, { status: "APPROVED" });
    const reporter = await asUser(app);
    const res = await app.inject({
      method: "POST",
      url: `/ugc/${post.id}/report`,
      remoteAddress: ip(),
      headers: { cookie: reporter.cookie },
      payload: { reason: "abuse" },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect((await prisma.ugcPost.findUniqueOrThrow({ where: { id: post.id } })).status).toBe(
      "PENDING",
    );
    expect(pageCache.busted).toContain(entry.id);
  });
});

describe("GET /admin/ugc/{id} — F-438: an all-organisations operator sees the post's own thread", () => {
  it("🔴 F-438: the thread of another organisation's post is not empty", async () => {
    const beta = await prisma.organization.create({ data: { key: `beta${uid()}`, name: "Beta" } });
    const alpha = await prisma.organization.create({
      data: { key: `alpha${uid()}`, name: "Alpha" },
    });
    const { entry } = await ugcEntry({ organizationId: beta.id });
    const root = await postOn(entry.id, { organizationId: beta.id, status: "APPROVED" });
    await postOn(entry.id, {
      organizationId: beta.id,
      status: "APPROVED",
      parentId: root.id,
      rootId: root.id,
    });
    const role = await prisma.role.create({ data: { key: `r${uid()}`, name: "R", level: 30 } });
    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "ugc:manage", scope: "all_orgs" },
    });
    const user = await prisma.user.create({ data: { email: `x-${uid()}@x.test`, role: "ADMIN" } });
    await prisma.membership.create({
      data: { userId: user.id, organizationId: alpha.id, status: "ACTIVE", roleId: role.id },
    });
    await invalidateUser(user.id);
    const res = await app.inject({
      method: "GET",
      url: `/admin/ugc/${root.id}`,
      headers: {
        cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
        "x-organization": alpha.key,
      },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json().thread).toHaveLength(2);
  });
});

describe("PATCH /ugc/me/{id} — F-440, F-441: an edit is screened and cannot land on a decided post", () => {
  const edit = (cookie: string, id: string, bodySource: string) =>
    app.inject({
      method: "PATCH",
      url: `/me/ugc/${id}`,
      remoteAddress: ip(),
      headers: { cookie },
      payload: { bodySource },
    });

  it("🔴 F-440: a clean post edited into links is spam, and stays out of public reads", async () => {
    const author = await asUser(app);
    const { entry, comments } = await ugcEntry();
    const post = await postOn(entry.id, { userId: author.id, authorName: null, authorEmail: null });
    const links =
      "http://a.example http://b.example http://c.example http://d.example http://e.example http://f.example";
    const res = await edit(author.cookie, post.id, links);
    expect(res.statusCode, res.body).toBe(200);
    expect((await prisma.ugcPost.findUniqueOrThrow({ where: { id: post.id } })).status).toBe(
      "SPAM",
    );
    // The author is not told: the answer still reads as pending.
    expect(res.json().status).toBe("PENDING");
    expect((await app.inject({ method: "GET", url: comments })).json().total).toBe(0);
  });

  it("🔴 F-441: an edit of a post a moderator decided in between is a 409, and writes nothing", async () => {
    const author = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await postOn(entry.id, { userId: author.id, authorName: null, authorEmail: null });
    // Between the edit's read and its write the moderator approves. The write is
    // made after that decision, which the read above does not know about.
    const { updateUgcPostBody } =
      await import("../../../src/repositories/ugc/ugc-post.repository.js");
    await prisma.ugcPost.update({ where: { id: post.id }, data: { status: "APPROVED" } });
    const result = await updateUgcPostBody(
      post.id,
      { bodySource: "late", bodyHtml: "<p>late</p>" },
      { status: "PENDING", windowStart: new Date(Date.now() - 60_000), organizationId: "org_root" },
    );
    expect(result, "the write repeats the state it was decided on").toBeNull();
    expect((await prisma.ugcPost.findUniqueOrThrow({ where: { id: post.id } })).bodySource).toBe(
      "hello",
    );
  });

  it("an edit by the author of a decided post is a 409 through the route", async () => {
    const author = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await postOn(entry.id, {
      userId: author.id,
      status: "APPROVED",
      authorName: null,
      authorEmail: null,
    });
    expectError(await edit(author.cookie, post.id, "changed"), 409);
  });
});

describe("GET composed page — F-442: the comment count is what the thread shows", () => {
  it("🔴 F-442: answers under a withdrawn root are not counted", async () => {
    const mod = await asAdmin(app, ["ugc:manage"]);
    const { entry, type, comments } = await ugcEntry();
    const root = await postOn(entry.id, { status: "APPROVED" });
    const other = await postOn(entry.id, { status: "APPROVED" });
    for (const parent of [root, root, other]) {
      await postOn(entry.id, { status: "APPROVED", parentId: parent.id, rootId: parent.id });
    }
    const page = () =>
      app.inject({
        method: "GET",
        url: `/content/${type.key}/${entry.slug}/page`,
        remoteAddress: ip(),
      });
    expect((await page()).json().ugc.comments.count).toBe(5);
    expect((await moderate(mod.cookie, root.id, "REJECTED")).statusCode).toBe(200);
    const thread = (await app.inject({ method: "GET", url: comments })).json();
    const shown = thread.items.reduce(
      (n: number, item: { replies?: unknown[] }) => n + 1 + (item.replies?.length ?? 0),
      0,
    );
    expect(shown).toBe(2);
    expect((await page()).json().ugc.comments.count).toBe(shown);
  });
});
