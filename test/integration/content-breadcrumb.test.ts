import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T14.4 — multi-parent breadcrumb / trail resolution.

describe("content breadcrumb (T14.4)", () => {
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
    vi.clearAllMocks();
  });

  const publishedEntry = (contentTypeId: string, slug: string, data: Prisma.InputJsonObject) =>
    prisma.entry.create({
      data: {
        contentTypeId,
        title: slug,
        slug,
        data,
        status: "PUBLISHED",
        publishedAt: new Date(),
      },
    });
  const edge = (fromEntryId: string, toEntryId: string, fieldKey: string) =>
    prisma.entryReference.create({ data: { fromEntryId, toEntryId, fieldKey, sortOrder: 0 } });

  /** country / method / program (primary parent = country; inheritance = method). */
  async function seedGraph() {
    const country = await prisma.contentType.create({
      data: { key: "country", name: "Country", kind: "COLLECTION" },
    });
    const method = await prisma.contentType.create({
      data: { key: "method", name: "Method", kind: "COLLECTION" },
    });
    const program = await prisma.contentType.create({
      data: {
        key: "program",
        name: "Program",
        kind: "COLLECTION",
        isRoutable: true,
        config: { breadcrumbParentField: "country", inheritsFrom: { fieldKey: "method" } },
      },
    });

    const italy = await publishedEntry(country.id, "italy", {});
    const study = await publishedEntry(method.id, "study", {});
    const other = await publishedEntry(method.id, "other", {});
    const p = await publishedEntry(program.id, "study-italy", {
      country: italy.id,
      method: study.id,
    });
    await edge(p.id, italy.id, "country");
    await edge(p.id, study.id, "method");
    return { study, other };
  }

  const crumbs = (url: string) =>
    app.inject({ method: "GET", url }).then((r) => ({
      status: r.statusCode,
      trail: r.statusCode === 200 ? r.json().trail.map((n: { slug: string }) => n.slug) : null,
    }));

  it("default trail climbs the primary parent (country)", async () => {
    await seedGraph();
    expect(await crumbs("/content/program/study-italy/breadcrumb")).toEqual({
      status: 200,
      trail: ["italy", "study-italy"],
    });
  });

  it("?via=<type>:<slug> climbs an alternate referenced ancestor", async () => {
    await seedGraph();
    expect(await crumbs("/content/program/study-italy/breadcrumb?via=method:study")).toEqual({
      status: 200,
      trail: ["study", "study-italy"],
    });
  });

  it("400s a via the entry does not reference, or an unknown via target", async () => {
    await seedGraph();
    expect((await crumbs("/content/program/study-italy/breadcrumb?via=method:other")).status).toBe(
      400,
    );
    expect((await crumbs("/content/program/study-italy/breadcrumb?via=method:ghost")).status).toBe(
      400,
    );
  });

  it("?via=term:<taxonomy>/<slug> uses the taxonomy path (T13 breadcrumb)", async () => {
    const post = await prisma.contentType.create({
      data: { key: "post", name: "Post", kind: "COLLECTION" },
    });
    const tax = await prisma.taxonomy.create({ data: { key: "blog_category", name: "Cat" } });
    const guides = await prisma.term.create({
      data: { taxonomyId: tax.id, name: "Guides", slug: "guides", path: "/", depth: 0 },
    });
    const visas = await prisma.term.create({
      data: {
        taxonomyId: tax.id,
        parentId: guides.id,
        name: "Visas",
        slug: "visas",
        path: `/${guides.id}/`,
        depth: 1,
      },
    });
    const article = await publishedEntry(post.id, "work-visa", {});
    await prisma.entryTerm.create({ data: { entryId: article.id, termId: visas.id } });

    expect(await crumbs("/content/post/work-visa/breadcrumb?via=term:blog_category/visas")).toEqual(
      {
        status: 200,
        trail: ["guides", "visas", "work-visa"],
      },
    );
    // an article not classified under the term → 400
    const other = await publishedEntry(post.id, "loose", {});
    expect(other.id).toBeTruthy();
    expect(
      (await crumbs("/content/post/loose/breadcrumb?via=term:blog_category/visas")).status,
    ).toBe(400);
  });

  it("an entry with no parent yields just itself", async () => {
    await seedGraph();
    expect(await crumbs("/content/method/study/breadcrumb")).toEqual({
      status: 200,
      trail: ["study"],
    });
  });

  it("terminates on a parent cycle instead of looping", async () => {
    const page = await prisma.contentType.create({
      data: {
        key: "page",
        name: "Page",
        kind: "COLLECTION",
        config: { breadcrumbParentField: "parent" },
      },
    });
    const a = await publishedEntry(page.id, "a", {});
    const b = await publishedEntry(page.id, "b", { parent: a.id });
    await prisma.entry.update({ where: { id: a.id }, data: { data: { parent: b.id } } });
    const res = await crumbs("/content/page/a/breadcrumb");
    expect(res.status).toBe(200); // bounded walk, no hang/crash
    expect(res.trail!.length).toBeLessThanOrEqual(10);
  });
});
