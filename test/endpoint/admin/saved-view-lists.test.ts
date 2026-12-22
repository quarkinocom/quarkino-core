import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdmin, asUser } from "../../helpers/actors.js";
import { ADMIN_RESOURCES } from "../../../src/services/admin/admin-resources.js";
import {
  MAX_COUNTED_VIEWS,
  SAVED_VIEW_LIST_URLS,
} from "../../../src/services/admin/saved-view-lists.js";

/**
 * #147 — a count per saved view, the lists a view can be saved for, and the
 * shape of a view's query.
 */

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");

const BASE = "/admin/saved-views";

describe("GET /admin/saved-views — #147: counts, lists and the query shape", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
  });

  async function save(cookie: string | undefined, name: string, query: unknown) {
    return app.inject({
      method: "POST",
      url: BASE,
      headers: { cookie },
      payload: { resource: "users", name, query },
    });
  }
  const list = async (cookie: string | undefined, qs = "") =>
    app.inject({ method: "GET", url: `${BASE}?resource=users${qs}`, headers: { cookie } });

  it("🔴 F-147.1: withCounts answers the rows each view's own list answers", async () => {
    const admin = await asAdmin(app);
    await asUser(app);
    await asUser(app);
    await prisma.user.updateMany({ where: { role: "CUSTOMER" }, data: { status: "DISABLED" } });
    await save(admin.cookie, "disabled", { filters: { status: "DISABLED" } });
    await save(admin.cookie, "everyone", { filters: {} });
    await save(admin.cookie, "free-form", { q: "x" });

    const plain = (await list(admin.cookie)).json();
    expect(plain.views.every((v: { count?: unknown }) => !("count" in v))).toBe(true);

    const res = await list(admin.cookie, "&withCounts=true");
    expect(res.statusCode, res.body).toBe(200);
    const byName = Object.fromEntries(res.json().views.map((v: { name: string }) => [v.name, v]));
    const direct = (
      await app.inject({
        method: "GET",
        url: "/admin/users?status=DISABLED",
        headers: { cookie: admin.cookie },
      })
    ).json().total;
    expect(direct).toBeGreaterThan(0);
    expect(byName.disabled.count).toBe(direct);
    expect(byName.everyone.count).toBeGreaterThanOrEqual(byName.disabled.count);
    // A query without the named shape cannot say which part is the filters.
    expect(byName["free-form"].count).toBeNull();
  });

  it("F-147.1: only MAX_COUNTED_VIEWS of a page are counted; a view that cannot be counted is null", async () => {
    const admin = await asAdmin(app);
    for (let i = 0; i < MAX_COUNTED_VIEWS + 2; i++) {
      await save(admin.cookie, `v${String(i).padStart(2, "0")}`, { filters: {} });
    }
    const res = await list(admin.cookie, "&withCounts=true&pageSize=100&sort=name");
    const counts = res.json().views.map((v: { count: number | null }) => v.count);
    expect(counts).toHaveLength(MAX_COUNTED_VIEWS + 2);
    expect(counts.slice(0, MAX_COUNTED_VIEWS).every((c: unknown) => typeof c === "number")).toBe(
      true,
    );
    expect(counts.slice(MAX_COUNTED_VIEWS)).toEqual([null, null]);

    // A stored view whose filter the list now refuses counts as null, not as an error.
    const stored = await prisma.savedView.findFirstOrThrow({ where: { name: "v00" } });
    await prisma.savedView.update({
      where: { id: stored.id },
      data: { query: { filters: { gone: "1" } } },
    });
    const again = (await list(admin.cookie, "&withCounts=true&pageSize=100&sort=name")).json();
    expect(again.views[0].count).toBeNull();
  });

  it("🔴 F-147.3: a filter the list does not take, or a value it would refuse, is a 422 on its field", async () => {
    const admin = await asAdmin(app);
    const unknown = await save(admin.cookie, "a", { filters: { nope: 1 } });
    expect(unknown.statusCode).toBe(422);
    expect(JSON.stringify(unknown.json())).toContain("query.filters.nope");
    const badValue = await save(admin.cookie, "b", { filters: { status: "SLEEPING" } });
    expect(badValue.statusCode).toBe(422);
    expect(JSON.stringify(badValue.json())).toContain("query.filters.status");
    const paging = await save(admin.cookie, "c", { filters: { pageSize: 5 } });
    expect(paging.statusCode).toBe(422);
    for (const query of [{ sort: 3 }, { columns: "a" }, { columns: [1] }, { filters: [] }]) {
      expect((await save(admin.cookie, "d", query)).statusCode, JSON.stringify(query)).toBe(422);
    }
    const ok = await save(admin.cookie, "e", {
      filters: { status: "ACTIVE", q: "ali" },
      sort: "-createdAt",
      columns: ["email", "status"],
    });
    expect(ok.statusCode, ok.body).toBe(201);
    // The same check on an edit.
    const patched = await app.inject({
      method: "PATCH",
      url: `${BASE}/${ok.json().id}`,
      headers: { cookie: admin.cookie },
      payload: { query: { filters: { status: "SLEEPING" } } },
    });
    expect(patched.statusCode).toBe(422);
  });

  it("F-147.3: a free-form query, as saved before the shape was named, is still accepted", async () => {
    const admin = await asAdmin(app);
    expect((await save(admin.cookie, "old", { q: "x", anything: [1, 2] })).statusCode).toBe(201);
    expect((await save(admin.cookie, "empty", {})).statusCode).toBe(201);
  });

  it("F-147.2: the lists a view is saved for are real GET routes, one per resource", () => {
    expect(Object.keys(SAVED_VIEW_LIST_URLS).sort()).toEqual(Object.keys(ADMIN_RESOURCES).sort());
    for (const url of Object.values(SAVED_VIEW_LIST_URLS)) {
      expect(app.hasRoute({ method: "GET", url }), url).toBe(true);
    }
  });
});
