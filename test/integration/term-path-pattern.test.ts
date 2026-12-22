import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const shards = await import("../../src/services/seo/sitemap/shards.js");
const { updateSettingForAdmin } = await import("../../src/services/settings/settings.service.js");
const { DEFAULT_SETTINGS_CAPABILITY } =
  await import("../../src/services/settings/setting-groups.js");
const { termPathPatternProblem, termPathOf } = await import("../../src/services/seo/term-path.js");

describe("GET /search — F-625: one setting decides where a term page lives", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    shards.resetSitemapRebuildStateForTests();
    const tax = await prisma.taxonomy.create({ data: { key: "gems", name: "Gems" } });
    await prisma.setting.create({
      data: {
        key: "term_path_pattern",
        group: "seo",
        label: "Term path",
        type: "TEXT",
        value: "/{key}/{slug}",
      },
    });
    await prisma.term.create({
      data: { taxonomyId: tax.id, name: "Sapphire", slug: "sapphire", description: "a blue gem" },
    });
  });

  const termSearchPath = async (): Promise<string> => {
    const res = await app.inject({ method: "GET", url: "/search?q=sapphire" });
    const hit = res.json().results.find((r: { slug: string; kind: string }) => r.kind === "term");
    return new URL(hit.url, "http://x.test").pathname;
  };
  const sitemapPaths = async (): Promise<string> => {
    await shards.regenerateSitemap("https://shop.example");
    return (await app.inject({ method: "GET", url: "/seo/sitemap-site-0.xml" })).body;
  };
  const setPattern = (value: string) =>
    updateSettingForAdmin("term_path_pattern", { value }, new Set([DEFAULT_SETTINGS_CAPABILITY]));

  it("🔴 F-625: by default search and the sitemap agree on /{key}/{slug}", async () => {
    expect(await termSearchPath()).toBe("/gems/sapphire");
    expect(await sitemapPaths()).toContain("<loc>https://shop.example/gems/sapphire</loc>");
  });

  it("🔴 F-625: changing the setting changes both outputs", async () => {
    await setPattern("/browse/{key}/{slug}");
    expect(await termSearchPath()).toBe("/browse/gems/sapphire");
    expect(shards.sitemapRegenerationPending()).toBe(true);
    expect(await sitemapPaths()).toContain("<loc>https://shop.example/browse/gems/sapphire</loc>");
  });

  it("🔴 F-625: a pattern without {slug}, with an unknown placeholder or not a path is refused", async () => {
    for (const bad of ["/gems/", "/{locale}/{slug}", "gems/{slug}", "/a b/{slug}"]) {
      await expect(setPattern(bad), bad).rejects.toMatchObject({ statusCode: 422 });
    }
    expect(termPathPatternProblem("/{key}/{slug}")).toBeNull();
    expect(termPathOf("/t/{slug}", "gems", "sapphire")).toBe("/t/sapphire");
  });
});
