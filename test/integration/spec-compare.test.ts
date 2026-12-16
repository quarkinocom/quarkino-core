import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T15.6 — comparison matrix: within-primary form, diff flags, null columns for
// disabled keys, published-only, entry cap, ETag.

describe("spec comparison (T15.6)", () => {
  let app: FastifyInstance;
  let cookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const admin = await prisma.user.create({
      data: { email: "admin@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie });
  const post = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url, headers: H(), payload });
  const patch = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url, headers: H(), payload });
  const put = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PUT", url, headers: H(), payload });
  const pub = (url: string) => app.inject({ method: "GET", url });

  async function setup() {
    const form = (
      await post("/admin/spec-forms", { key: "phone-specs", name: "Phone specs" })
    ).json().form;
    const main = (await post(`/admin/spec-forms/${form.id}/groups`, { name: "Main" })).json().group;
    const ram = (
      await post(`/admin/spec-forms/${form.id}/groups/${main.id}/keys`, {
        key: "ram",
        label: "RAM",
        type: "NUMBER",
        unit: "GB",
      })
    ).json().key;
    const fiveG = (
      await post(`/admin/spec-forms/${form.id}/groups/${main.id}/keys`, {
        key: "five_g",
        label: "5G",
        type: "BOOLEAN",
      })
    ).json().key;

    const type = (
      await post("/admin/content-types", {
        key: "phone",
        name: "Phone",
        kind: "COLLECTION",
        isRoutable: true,
      })
    ).json().contentType;
    await patch(`/admin/content-types/${type.id}`, { config: { specFormKey: "phone-specs" } });

    const mkEntry = async (
      slug: string,
      values: Record<string, unknown>,
      disabledKeyIds: string[],
      status: "PUBLISHED" | "DRAFT",
    ) => {
      const entry = (
        await post("/admin/entries", { contentTypeId: type.id, title: slug, slug, data: {} })
      ).json().entry;
      await put(`/admin/entries/${entry.id}/specs`, { values, disabledKeyIds });
      if (status === "PUBLISHED") await post(`/admin/entries/${entry.id}/publish`, {});
      return entry;
    };

    await mkEntry("x100", { [ram.id]: 8, [fiveG.id]: true }, [], "PUBLISHED");
    await mkEntry("x200", { [ram.id]: 8 }, [fiveG.id], "PUBLISHED"); // five_g disabled
    await mkEntry("x300", { [ram.id]: 12 }, [], "DRAFT"); // draft → omitted
    return { ram, fiveG };
  }

  it("builds a matrix over the requested published entries", async () => {
    await setup();
    const res = await pub("/content/phone/specs/compare?slugs=x100,x200");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.formKey).toBe("phone-specs");
    expect(body.entries.map((e: { slug: string }) => e.slug)).toEqual(["x100", "x200"]);

    const rows = body.groups[0].keys;
    const ramRow = rows.find((r: { key: string }) => r.key === "ram");
    const fiveRow = rows.find((r: { key: string }) => r.key === "five_g");
    expect(ramRow.values).toEqual([8, 8]);
    // five_g is disabled for x200 → its column is null (still a row for x100).
    expect(fiveRow.values).toEqual([true, null]);
  });

  it("flags differing rows when diff=true", async () => {
    await setup();
    const body = (await pub("/content/phone/specs/compare?slugs=x100,x200&diff=true")).json();
    const rows = body.groups[0].keys;
    expect(rows.find((r: { key: string }) => r.key === "ram").differs).toBe(false); // 8 == 8
    expect(rows.find((r: { key: string }) => r.key === "five_g").differs).toBe(true); // true vs null
  });

  it("omits draft/unknown slugs (no draft values leak)", async () => {
    await setup();
    const body = (await pub("/content/phone/specs/compare?slugs=x100,x300,ghost")).json();
    expect(body.entries.map((e: { slug: string }) => e.slug)).toEqual(["x100"]);
  });

  it("400s an empty slug list and more than the max, ETags the response", async () => {
    await setup();
    expect((await pub("/content/phone/specs/compare?slugs=")).statusCode).toBe(400);
    expect((await pub("/content/phone/specs/compare?slugs=a,b,c,d,e,f")).statusCode).toBe(400);

    const first = await pub("/content/phone/specs/compare?slugs=x100,x200");
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();
    const revalidate = await app.inject({
      method: "GET",
      url: "/content/phone/specs/compare?slugs=x100,x200",
      headers: { "if-none-match": etag },
    });
    expect(revalidate.statusCode).toBe(304);
  });
});
