import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Per-entry visibility across every channel it could leak through (M33 T33.3b).
 *
 * One test per channel, and every one of them goes through the ROUTE. That is
 * not ceremony: T33.3a's scope tests asserted against Prisma directly, which is
 * exactly why nobody noticed that the `?q=` branch of the same list never
 * applied the fragment it was handed.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");

let app: FastifyInstance;
let typeId: string;
/** The role a restricted entry is pinned to. */
let editorRoleId: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  const type = await prisma.contentType.create({
    data: { key: "note", name: "Note", kind: "COLLECTION", isRoutable: true, searchable: true },
  });
  typeId = type.id;
  editorRoleId = (
    await prisma.role.create({ data: { key: "vis_editor", name: "Editor", level: 40 } })
  ).id;
});

/** An admin holding one role that grants `capabilities`. */
async function admin(capabilities: string[], opts: { roleId?: string; level?: number } = {}) {
  const user = await prisma.user.create({
    data: { email: `a-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
  });
  const roleId =
    opts.roleId ??
    (
      await prisma.role.create({
        data: {
          key: `k_${Math.random().toString(36).slice(2)}`,
          name: "Custom",
          level: opts.level ?? 30,
        },
      })
    ).id;
  await prisma.roleCapability.createMany({
    data: capabilities.map((capability) => ({ roleId, capability })),
    skipDuplicates: true,
  });
  await prisma.roleAssignment.create({ data: { userId: user.id, roleId } });
  await invalidateUser(user.id);
  return { id: user.id, roleId, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
}

async function entry(title: string, visibleToRoleIds: string[] = []) {
  return prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title,
      slug: title.toLowerCase(),
      urlEncode: title.toLowerCase(),
      data: {},
      status: "PUBLISHED",
      publishedAt: new Date(),
      visibleToRoleIds,
    },
  });
}

const get = (url: string, cookie?: string) =>
  app.inject({ method: "GET", url, ...(cookie ? { headers: { cookie } } : {}) });

const send = (
  method: "POST" | "PATCH" | "DELETE",
  url: string,
  cookie: string,
  payload?: unknown,
) =>
  app.inject({
    method,
    url,
    headers: { cookie },
    ...(payload === undefined ? {} : { payload }),
  } as never);

describe("per-entry visibility (M33 T33.3b)", () => {
  describe("the admin list", () => {
    it("hides a restricted entry from an admin who holds no listed role (AC1)", async () => {
      const support = await admin(["content:manage"]);
      await entry("Secret", [editorRoleId]);
      await entry("Open");

      const body = (await get("/admin/entries?page=1&pageSize=50", support.cookie)).json() as {
        entries: { title: string }[];
        total: number;
      };
      expect(body.entries.map((e) => e.title)).toEqual(["Open"]);
      // The total is the assertion that fails if this ever becomes a filter
      // applied after fetching rather than a clause in the query.
      expect(body.total).toBe(1);
    });

    it("shows it to a holder of one of its roles (AC1)", async () => {
      const editor = await admin(["content:manage"], { roleId: editorRoleId });
      await entry("Secret", [editorRoleId]);

      const body = (await get("/admin/entries?page=1&pageSize=50", editor.cookie)).json() as {
        entries: { title: string }[];
        total: number;
      };
      expect(body.entries.map((e) => e.title)).toEqual(["Secret"]);
      expect(body.total).toBe(1);
    });

    it("applies through the ?q= branch too, which is raw SQL", async () => {
      const support = await admin(["content:manage"]);
      await entry("Alpha", [editorRoleId]);
      await entry("Alphaopen");

      const body = (
        await get("/admin/entries?page=1&pageSize=50&q=alpha", support.cookie)
      ).json() as { entries: { title: string }[]; total: number };
      expect(body.entries.map((e) => e.title)).toEqual(["Alphaopen"]);
      expect(body.total).toBe(1);
    });
  });

  describe("the admin detail", () => {
    it("is a 404, not a 403 — the caller must not learn the row exists", async () => {
      const support = await admin(["content:manage"]);
      const secret = await entry("Secret", [editorRoleId]);
      expect((await get(`/admin/entries/${secret.id}`, support.cookie)).statusCode).toBe(404);
    });

    it("opens for a holder", async () => {
      const editor = await admin(["content:manage"], { roleId: editorRoleId });
      const secret = await entry("Secret", [editorRoleId]);
      expect((await get(`/admin/entries/${secret.id}`, editor.cookie)).statusCode).toBe(200);
    });
  });

  describe("admin search", () => {
    it("does not return a restricted entry to a non-holder", async () => {
      const support = await admin(["content:manage"]);
      await entry("Zebrasecret", [editorRoleId]);
      await entry("Zebraopen");

      const body = (await get("/admin/search?q=zebra", support.cookie)).json() as {
        groups: { provider: string; hits: { title: string }[] }[];
      };
      const titles = body.groups.flatMap((g) => g.hits.map((h) => h.title));
      expect(titles).toEqual(["Zebraopen"]);
    });
  });

  describe("the public surfaces (AC2)", () => {
    it("404s a restricted entry although it is PUBLISHED", async () => {
      const secret = await entry("Secret", [editorRoleId]);
      expect(secret.status).toBe("PUBLISHED");
      expect((await get("/content/note/secret")).statusCode).toBe(404);
      expect((await get("/content/note/open")).statusCode).toBe(404); // does not exist yet
    });

    it("keeps it out of the public list", async () => {
      await entry("Secret", [editorRoleId]);
      await entry("Open");
      const body = (await get("/content/note")).json() as { entries: { slug: string }[] };
      expect(body.entries.map((e) => e.slug)).toEqual(["open"]);
    });

    it("keeps it out of the sitemap — being listed there is itself the disclosure", async () => {
      await entry("Secret", [editorRoleId]);
      await entry("Open");
      const body = (await get("/seo/sitemap")).json() as { urls: { loc: string }[] };
      const locs = body.urls.map((u) => u.loc).join(" ");
      expect(locs).toContain("open");
      expect(locs).not.toContain("secret");
    });

    it("keeps it out of public search", async () => {
      await entry("Xenonsecret", [editorRoleId]);
      await entry("Xenonopen");
      const body = (await get("/search?q=xenon")).json() as { results: { title: string }[] };
      expect(body.results.map((r) => r.title)).toEqual(["Xenonopen"]);
    });
  });

  describe("bulk actions (AC3)", () => {
    it("refuses the whole selection, names the count, and modifies nothing", async () => {
      const support = await admin(["content:manage"]);
      const open = await entry("Open");
      const secret = await entry("Secret", [editorRoleId]);

      const res = await app.inject({
        method: "POST",
        url: "/admin/bulk/entries",
        headers: { cookie: support.cookie },
        payload: { action: "unpublish", ids: [open.id, secret.id] },
      });
      expect(res.statusCode).toBe(403);
      expect(JSON.stringify(res.json())).toContain("1");

      // Nothing was written — the visible row is untouched.
      const after = await prisma.entry.findUniqueOrThrow({ where: { id: open.id } });
      expect(after.status).toBe("PUBLISHED");
    });
  });

  describe("the install tier", () => {
    it("sees a restricted entry it holds no role for", async () => {
      const root = await admin(["instance:manage", "content:manage"]);
      const secret = await entry("Secret", [editorRoleId]);
      expect((await get(`/admin/entries/${secret.id}`, root.cookie)).statusCode).toBe(200);
    });

    it("is the recovery path when the pinned role no longer exists", async () => {
      const root = await admin(["instance:manage", "content:manage"]);
      const support = await admin(["content:manage"]);
      const secret = await entry("Secret", ["role_that_never_existed"]);

      expect((await get(`/admin/entries/${secret.id}`, support.cookie)).statusCode).toBe(404);
      expect((await get(`/admin/entries/${secret.id}`, root.cookie)).statusCode).toBe(200);
    });
  });

  describe("an empty list changes nothing (AC5)", () => {
    it("is visible to the public and to every admin", async () => {
      const support = await admin(["content:manage"]);
      await entry("Open");
      expect((await get("/content/note/open")).statusCode).toBe(200);
      const body = (await get("/admin/entries?page=1&pageSize=50", support.cookie)).json() as {
        total: number;
      };
      expect(body.total).toBe(1);
    });
  });

  describe("the write surface", () => {
    it("stores the restriction and reads it back", async () => {
      const root = await admin(["instance:manage", "content:manage"]);
      const created = await app.inject({
        method: "POST",
        url: "/admin/entries",
        headers: { cookie: root.cookie },
        payload: {
          contentTypeId: typeId,
          title: "Fresh",
          slug: "fresh",
          data: {},
          visibleToRoleIds: [editorRoleId],
        },
      });
      expect(created.statusCode).toBe(201);
      // The response schema has to declare the field or fast-json-stringify
      // drops it silently, and the panel reads back an unrestricted entry.
      expect(
        (created.json() as { entry: { visibleToRoleIds: string[] } }).entry.visibleToRoleIds,
      ).toEqual([editorRoleId]);
    });

    it("🔴 #349: refuses a restriction that hides the entry from its writer, and writes nothing", async () => {
      const writer = await admin(["content:manage"]);
      const create = (visibleToRoleIds: string[]) =>
        send("POST", "/admin/entries", writer.cookie, {
          contentTypeId: typeId,
          title: "Mine",
          slug: `mine-${visibleToRoleIds.length}`,
          data: {},
          visibleToRoleIds,
        });
      // It was saved, and the answer was a 404.
      const refused = await create([editorRoleId]);
      expect(refused.statusCode, refused.body).toBe(422);
      expect(refused.json().error).toMatchObject({
        key: "entry.restriction_excludes_you",
        details: { fields: { visibleToRoleIds: expect.any(String) } },
      });
      expect(await prisma.entry.count()).toBe(0);

      const made = await create([editorRoleId, writer.roleId]);
      expect(made.statusCode, made.body).toBe(201);
      const id = made.json().entry.id as string;
      const locked = await send("PATCH", `/admin/entries/${id}`, writer.cookie, {
        title: "Changed",
        visibleToRoleIds: [editorRoleId],
      });
      expect(locked.statusCode, locked.body).toBe(422);
      expect(await prisma.entry.findUniqueOrThrow({ where: { id } })).toMatchObject({
        title: "Mine",
        visibleToRoleIds: [editorRoleId, writer.roleId],
      });

      // The install tier sees every entry, so it may restrict one to anybody.
      const owner = await admin(["content:manage", "instance:manage"]);
      const given = await send("PATCH", `/admin/entries/${id}`, owner.cookie, {
        visibleToRoleIds: [editorRoleId],
      });
      expect(given.statusCode, given.body).toBe(200);
    });

    it("refuses a role id that names no role", async () => {
      const root = await admin(["instance:manage", "content:manage"]);
      const res = await app.inject({
        method: "POST",
        url: "/admin/entries",
        headers: { cookie: root.cookie },
        payload: {
          contentTypeId: typeId,
          title: "Bad",
          slug: "bad",
          data: {},
          visibleToRoleIds: ["nope"],
        },
      });
      expect(res.statusCode).toBe(422);
      expect(await prisma.entry.count({ where: { slug: "bad" } })).toBe(0);
    });

    it("clears the restriction with an empty array, and leaves it alone when absent", async () => {
      const root = await admin(["instance:manage", "content:manage"]);
      const secret = await entry("Secret", [editorRoleId]);

      const patch = (payload: Record<string, unknown>) =>
        app.inject({
          method: "PATCH",
          url: `/admin/entries/${secret.id}`,
          headers: { cookie: root.cookie },
          payload,
        });

      await patch({ title: "Renamed" });
      expect(
        (await prisma.entry.findUniqueOrThrow({ where: { id: secret.id } })).visibleToRoleIds,
      ).toEqual([editorRoleId]);

      await patch({ visibleToRoleIds: [] });
      expect(
        (await prisma.entry.findUniqueOrThrow({ where: { id: secret.id } })).visibleToRoleIds,
      ).toEqual([]);
    });
  });

  describe("deleting the pinned role", () => {
    it("moves the restriction to the reassignment target rather than dropping it", async () => {
      // Deleting a role needs to outrank it (T33.1d), so this actor sits above
      // the level-40 role under test.
      const root = await admin(["instance:manage", "content:manage", "users:manage"], {
        level: 90,
      });
      const target = await prisma.role.create({
        data: {
          key: "vis_target",
          name: "Target",
          level: 20,
          // Reassignment moves the people to THIS role, so it has to be able to
          // reach the admin list at all — otherwise the assertion below would
          // be measuring a missing capability rather than visibility.
          capabilities: { create: [{ capability: "content:manage" }] },
        },
      });
      const holder = await admin(["content:manage"], { roleId: editorRoleId });
      const secret = await entry("Secret", [editorRoleId]);

      const res = await app.inject({
        method: "DELETE",
        url: `/admin/roles/${editorRoleId}?reassignTo=${target.id}`,
        headers: { cookie: root.cookie },
      });
      expect(res.statusCode).toBeLessThan(300);

      const after = await prisma.entry.findUniqueOrThrow({ where: { id: secret.id } });
      // Not emptied — emptying would mean "unrestricted", i.e. deleting a role
      // would publish the content it was hiding.
      expect(after.visibleToRoleIds).toEqual([target.id]);

      await invalidateUser(holder.id);
      expect((await get(`/admin/entries/${secret.id}`, holder.cookie)).statusCode).toBe(200);
    });
  });

  /**
   * 🔴 The WRITE channels (#867).
   *
   * The detail read above honoured the restriction from the day it was written.
   * Eleven siblings did not, because `findEntryById` — the resolver with no
   * organisation axis and an OPTIONAL viewer — was what they all called, and an
   * optional narrowing is one that gets left out: 37 of the 38 call sites on
   * the two entry resolvers omitted it.
   *
   * The module's own header says what that costs: "the forgotten channel is the
   * vulnerability". These are the forgotten channels, and DELETE is the one the
   * issue names, because the restriction exists to keep a row away from people
   * and being unable to see it is not the same as being unable to destroy it.
   *
   * Written as a table rather than as one scenario each: what matters is that
   * NONE of them is reachable, and a list makes the next one somebody adds
   * visibly absent.
   */
  describe("the admin write channels (#867)", () => {
    it("refuses every by-id write on a restricted entry, and changes nothing", async () => {
      const support = await admin(["content:manage"]);
      const secret = await entry("Secret", [editorRoleId]);
      const before = await prisma.entry.findUniqueOrThrow({ where: { id: secret.id } });

      const attempts: [string, () => Promise<{ statusCode: number }>][] = [
        [
          "PATCH /admin/entries/:id",
          () => send("PATCH", `/admin/entries/${secret.id}`, support.cookie, { title: "Renamed" }),
        ],
        [
          "GET /admin/entries/:id/effective",
          () => get(`/admin/entries/${secret.id}/effective`, support.cookie),
        ],
        [
          "POST /admin/entries/:id/publish",
          () => send("POST", `/admin/entries/${secret.id}/publish`, support.cookie),
        ],
        [
          "POST /admin/entries/:id/unpublish",
          () => send("POST", `/admin/entries/${secret.id}/unpublish`, support.cookie),
        ],
        [
          "PATCH /admin/entries/:id/schedule",
          () =>
            send("PATCH", `/admin/entries/${secret.id}/schedule`, support.cookie, {
              publishAt: new Date(Date.now() + 86_400_000).toISOString(),
            }),
        ],
        [
          "DELETE /admin/entries/:id",
          () => send("DELETE", `/admin/entries/${secret.id}`, support.cookie),
        ],
      ];

      const outcomes: string[] = [];
      for (const [name, run] of attempts) outcomes.push(`${name}: ${(await run()).statusCode}`);

      // 404 throughout, never 403: a caller must not learn the row exists.
      expect(outcomes).toEqual(attempts.map(([name]) => `${name}: 404`));

      // The status is the smaller half. The row is what says the refusal
      // happened before the write rather than after it — a DELETE that 404s
      // and still soft-deletes has already done the damage.
      const after = await prisma.entry.findUniqueOrThrow({ where: { id: secret.id } });
      expect(after.title).toBe(before.title);
      expect(after.status).toBe(before.status);
      expect(after.deletedAt).toBeNull();
    });

    it("lets a holder of the listed role do all of them", async () => {
      // Without this the six refusals above would be satisfied by a surface
      // that refuses everybody, which is the state #1047 and #691 were.
      const editor = await admin(["content:manage"], { roleId: editorRoleId });
      const secret = await entry("Secret", [editorRoleId]);

      expect(
        (await send("PATCH", `/admin/entries/${secret.id}`, editor.cookie, { title: "Renamed" }))
          .statusCode,
      ).toBe(200);
      expect((await get(`/admin/entries/${secret.id}/effective`, editor.cookie)).statusCode).toBe(
        200,
      );
      expect(
        (await send("POST", `/admin/entries/${secret.id}/unpublish`, editor.cookie)).statusCode,
      ).toBe(200);
      expect(
        (await send("DELETE", `/admin/entries/${secret.id}`, editor.cookie)).statusCode,
      ).toBeLessThan(300);
    });

    it("refuses to curate a restricted entry into a public rail", async () => {
      // The sharpest of the family: a collection rail is a PUBLIC surface, so
      // putting a row nobody may read onto one publishes exactly what the
      // restriction exists to hide.
      const support = await admin(["content:manage"]);
      const secret = await entry("Secret", [editorRoleId]);
      const collection = await prisma.collection.create({
        data: { key: `rail-${Math.random().toString(36).slice(2)}`, title: "Rail" },
      });

      const res = await send("POST", `/admin/collections/${collection.id}/items`, support.cookie, {
        memberType: "entry",
        memberId: secret.id,
      });
      // 422 since #1041: `memberId` is a body field, so §1 of the contract
      // standards puts it on the named side. The property this scenario is
      // about — a restricted entry is refused exactly as an absent one is —
      // is unchanged; only the status it shares with them moved.
      expect(res.statusCode).toBe(422);
      expect(res.json().error.details.fields).toHaveProperty("memberId");
      expect(await prisma.collectionItem.count({ where: { collectionId: collection.id } })).toBe(0);
    });
  });
});
