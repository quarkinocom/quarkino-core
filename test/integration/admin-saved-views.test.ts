import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InjectBody } from "../helpers/http.js";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

type Role = "SUPER_ADMIN" | "EDITOR" | "FULFILLMENT" | null;

describe("saved views (M21 T21.4)", () => {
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

  async function admin(adminRole: Role): Promise<{ id: string; cookie: string }> {
    const u = await prisma.user.create({
      data: { email: `a-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
    });
    // A ROLE-scoped view is shared with people who hold a role in common with
    // its owner (#537), so the actor has to actually hold one.
    await giveSystemRole(u.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
    return { id: u.id, cookie: `access_token=${app.jwt.sign({ userId: u.id })}` };
  }

  const create = (cookie: string, body: InjectBody) =>
    app.inject({ method: "POST", url: "/admin/saved-views", headers: { cookie }, payload: body });
  const list = (cookie: string, resource: string) =>
    app.inject({
      method: "GET",
      url: `/admin/saved-views?resource=${resource}`,
      headers: { cookie },
    });

  it("creates a PRIVATE view; other admins never see it", async () => {
    const a = await admin(null);
    const b = await admin(null);
    const res = await create(a.cookie, {
      resource: "entries",
      name: "My drafts",
      query: { status: "DRAFT" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ scope: "PRIVATE", mine: true, isDefault: false });
    // Was `list(...) && (await list(...))`: the left side is a Promise, so it is
    // always truthy and the `&&` decided nothing — it just fired a second
    // request nobody awaited.
    expect((await list(b.cookie, "entries")).json().views).toEqual([]);
  });

  it("403 without the resource capability; 400 for an unknown resource", async () => {
    const editor = await admin("EDITOR"); // no users:manage
    expect(
      (await create(editor.cookie, { resource: "users", name: "x", query: {} })).statusCode,
    ).toBe(403);
    expect((await list(editor.cookie, "users")).statusCode).toBe(403);
    const su = await admin(null);
    expect((await create(su.cookie, { resource: "nope", name: "x", query: {} })).statusCode).toBe(
      400,
    );
  });

  it("409 on a duplicate (owner, resource, name)", async () => {
    const a = await admin(null);
    await create(a.cookie, { resource: "entries", name: "dupe", query: {} });
    expect(
      (await create(a.cookie, { resource: "entries", name: "dupe", query: {} })).statusCode,
    ).toBe(409);
  });

  it("scope ALL is visible to any admin holding the capability, not to those without", async () => {
    const su = await admin(null);
    const created = await create(su.cookie, {
      resource: "entries",
      name: "Team all",
      query: {},
      scope: "ALL",
    });
    expect(created.statusCode).toBe(201);
    // EDITOR has content:manage → sees it as a shared view.
    const editor = await admin("EDITOR");
    const editorViews = (await list(editor.cookie, "entries")).json().views as {
      name: string;
      mine: boolean;
    }[];
    expect(editorViews.find((v) => v.name === "Team all")).toMatchObject({ mine: false });
    // FULFILLMENT lacks content:manage → the whole resource is 403.
    const ful = await admin("FULFILLMENT");
    expect((await list(ful.cookie, "entries")).statusCode).toBe(403);
  });

  it("scope ROLE is visible only to admins sharing the owner's role", async () => {
    const e1 = await admin("EDITOR");
    await create(e1.cookie, {
      resource: "entries",
      name: "Editors only",
      query: {},
      scope: "ROLE",
    });
    const e2 = await admin("EDITOR");
    const e2Views = (await list(e2.cookie, "entries")).json().views as { name: string }[];
    expect(e2Views.some((v) => v.name === "Editors only")).toBe(true);
    // A SUPER_ADMIN holds the capability but is a different role → must NOT see it.
    const su = await admin(null);
    const suViews = (await list(su.cookie, "entries")).json().views as { name: string }[];
    expect(suViews.some((v) => v.name === "Editors only")).toBe(false);
  });

  it("only the owner may mutate a shared view (403), and a private view of another is 404", async () => {
    const a = await admin(null);
    const b = await admin(null);
    const shared = (
      await create(a.cookie, { resource: "entries", name: "Shared", query: {}, scope: "ALL" })
    ).json();
    const priv = (await create(a.cookie, { resource: "entries", name: "Priv", query: {} })).json();
    // B can see the shared view but can't edit/delete it → 403.
    const patchShared = await app.inject({
      method: "PATCH",
      url: `/admin/saved-views/${shared.id}`,
      headers: { cookie: b.cookie },
      payload: { name: "hijack" },
    });
    expect(patchShared.statusCode).toBe(403);
    // B can't even see A's private view → 404.
    const delPriv = await app.inject({
      method: "DELETE",
      url: `/admin/saved-views/${priv.id}`,
      headers: { cookie: b.cookie },
    });
    expect(delPriv.statusCode).toBe(404);
  });

  it("team default (ALL) and private default are independent, single per audience", async () => {
    const a = await admin(null);
    const one = (
      await create(a.cookie, {
        resource: "entries",
        name: "All-1",
        query: {},
        scope: "ALL",
        isDefault: true,
      })
    ).json();
    const two = (
      await create(a.cookie, { resource: "entries", name: "All-2", query: {}, scope: "ALL" })
    ).json();
    const priv = (
      await create(a.cookie, { resource: "entries", name: "Priv-def", query: {}, isDefault: true })
    ).json();

    // Make All-2 the team default → All-1 cleared, private default untouched.
    const def = await app.inject({
      method: "POST",
      url: `/admin/saved-views/${two.id}/default`,
      headers: { cookie: a.cookie },
    });
    expect(def.statusCode).toBe(200);
    expect(def.json().isDefault).toBe(true);

    const byId = new Map(
      ((await list(a.cookie, "entries")).json().views as { id: string; isDefault: boolean }[]).map(
        (v) => [v.id, v.isDefault],
      ),
    );
    expect(byId.get(two.id)).toBe(true);
    expect(byId.get(one.id)).toBe(false); // prior team default cleared
    expect(byId.get(priv.id)).toBe(true); // private default independent
  });

  it("rejects an oversized query with 400", async () => {
    const a = await admin(null);
    const res = await create(a.cookie, {
      resource: "entries",
      name: "big",
      query: { blob: "x".repeat(9000) },
    });
    expect(res.statusCode).toBe(400);
  });

  it("cascades on owner delete", async () => {
    const a = await admin(null);
    await create(a.cookie, { resource: "entries", name: "gone-with-me", query: {} });
    await prisma.user.delete({ where: { id: a.id } });
    expect(await prisma.savedView.count({ where: { ownerId: a.id } })).toBe(0);
  });
});
