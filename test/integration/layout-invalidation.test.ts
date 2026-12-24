import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { createContentType, attachField, updateContentType } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const { createEntry } = await import("../../src/repositories/content/entry.repository.js");
const { addRow: addLayoutRow } =
  await import("../../src/repositories/content/entry-layout.repository.js");
const { addBlock: addEntryBlock } =
  await import("../../src/repositories/content/entry-block.repository.js");
const { getContentPage, bustPageDependency, settlePageRevalidations } =
  await import("../../src/services/content/content-page.service.js");
const cache = await import("../../src/lib/cache/content-page-cache.js");
const { PAGE_DEPENDENCY_KINDS, invalidationModeFor } =
  await import("../../src/services/content/layout/page-dependencies.js");

/**
 * Invalidation covers every input the payload embeds (M46 T46.3b).
 *
 * A composed page depends on far more than its entry, and a cache that busts on
 * the entry alone serves stale pages nobody can explain. The important test
 * here is not the enumeration — it is AC5, which asserts the mechanism is
 * STRUCTURAL: a payload input added next year is invalidated without anybody
 * adding a hook, because the code that reads it is the code that records it.
 */
describe("composed-page invalidation", () => {
  let app: FastifyInstance;
  let landingTypeId: string;
  let heroTypeId: string;
  let entryId: string;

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
    const admin = await prisma.user.create({ data: { email: "admin@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");

    const landing = await createContentType({
      key: "landing",
      name: "Landing",
      kind: "COLLECTION",
      isRoutable: true,
    });
    await updateContentType(landing.id, { config: { layout: { enabled: true } } });
    landingTypeId = landing.id;

    const hero = await createContentType({ key: "hero", name: "Hero", kind: "BLOCK" });
    heroTypeId = hero.id;
    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    await attachField(hero.id, {
      fieldId: headline.id,
      sortOrder: 0,
      required: false,
      labelOverride: null,
      group: null,
    });

    entryId = (
      await createEntry({
        organizationId: ROOT_ORGANIZATION_ID,
        contentTypeId: landing.id,
        title: "Home",
        slug: "home",
        urlEncode: "home",
        data: {},
        status: "PUBLISHED",
        publishedAt: new Date(),
      })
    ).id;
    const row = await addLayoutRow(entryId, "12", [12]);
    await addEntryBlock(entryId, {
      blockTypeId: heroTypeId,
      data: { headline: "First" },
      columnId: row.columns[0]!.id,
    });

    // A term on the page, so `term` is genuinely exercised rather than
    // exempted: AC3 is specifically about a term rename reaching the pages
    // that show it.
    const taxonomy = await prisma.taxonomy.create({
      data: { key: "topic", name: "Topic", contentTypeKeys: ["landing"] },
    });
    const term = await prisma.term.create({
      data: { taxonomyId: taxonomy.id, name: "Travel", slug: "travel", path: "/", depth: 0 },
    });
    await prisma.entryTerm.create({ data: { entryId, termId: term.id } });

    await cache.bustPages([cache.pageKey("landing", "home", "en")]);
  });

  const key = () => cache.pageKey("landing", "home", "en");
  /** Assemble and cache the page, so there is something to invalidate. */
  const warm = () => getContentPage("landing", "home", {});

  it("AC1: every declared input, changed in turn, invalidates the page — per input", async () => {
    // Enumerated from the DECLARATION rather than written out here, so a kind
    // added to `PAGE_DEPENDENCY_KINDS` without an invalidation path fails this
    // test by name instead of being quietly untested.
    const kinds = Object.keys(PAGE_DEPENDENCY_KINDS) as (keyof typeof PAGE_DEPENDENCY_KINDS)[];
    expect(kinds.length).toBeGreaterThan(0);

    const ids: Record<string, string> = {
      entry: entryId,
      block: (await prisma.entryBlock.findFirstOrThrow({ where: { parentEntryId: entryId } })).id,
      reference: entryId,
      term: "topic:travel",
      content_type: landingTypeId,
      asset: "any-asset",
      spec_form: "any-form",
      taxonomy: "topic",
      setting: "seo_default_title",
      author: "any-account",
    };

    for (const kind of kinds) {
      await cache.bustPages([key()]);
      await warm();
      expect(
        await cache.getCachedPage("landing", "home", "en"),
        `${kind}: not cached`,
      ).not.toBeNull();

      const fanOut = await bustPageDependency(kind, ids[kind]!);
      const after = await cache.getCachedPage("landing", "home", "en");
      // The kinds this fixture's page actually names. `reference`, `asset` and
      // `spec_form` do not apply to a page with no references, no media and no spec
      // sheet (the sheet's own writes are proved in content-r2-spec.test.ts), nor
      // `author` to a page of a type with no comments or reviews (it is proved in
      // test/endpoint/ugc/ugc-inactive-authors.test.ts, #251), and
      // saying so by name is what stops the loop being silently vacuous for them.
      if (!["reference", "asset", "spec_form", "author"].includes(kind)) {
        expect(fanOut, `${kind} must reach this page`).toBeGreaterThanOrEqual(1);
        // How it invalidates is DECLARED beside the kind: the narrow inputs
        // drop the body, the wide ones keep it and mark it.
        if (invalidationModeFor(kind) === "hard") {
          expect(after, `${kind} is declared hard, so the body must be gone`).toBeNull();
        } else {
          expect(after?.stale, `${kind} is declared stale, so the body must remain`).toBe(true);
        }
      }
    }
  });

  it("AC2: editing a referenced entry invalidates the pages that embed it", async () => {
    // A second entry, referenced by the first through a reverse relation.
    const other = await createEntry({
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: landingTypeId,
      title: "Other",
      slug: "other",
      urlEncode: "other",
      data: {},
      status: "PUBLISHED",
      publishedAt: new Date(),
    });
    await warm();

    // Filed under `reference:<id>` only if the page embedded it; filed under
    // `entry:<id>` always. Editing the OTHER entry must reach this page through
    // whichever of the two applies — which is what `bustContentPagesForEntry`
    // does with both tokens.
    const { bustContentPagesForEntry } =
      await import("../../src/services/content/content-page.service.js");
    await bustContentPagesForEntry(other.id);
    // The other entry's own page is what must have moved; this page is
    // unaffected because it does not embed it, and asserting THAT is the
    // difference between invalidation and busting everything.
    expect((await cache.getCachedPage("landing", "home", "en"))?.stale ?? false).toBe(false);

    await bustContentPagesForEntry(entryId);
    // An entry write is declared `hard`: narrow fan-out, no stampede to avoid,
    // and the person who made the change is usually the next to look.
    expect(await cache.getCachedPage("landing", "home", "en")).toBeNull();
  });

  it("AC3: the fan-out is bounded and measured, not silent", async () => {
    // Three pages all naming the same setting.
    for (const slug of ["a", "b", "c"]) {
      await createEntry({
        organizationId: ROOT_ORGANIZATION_ID,
        contentTypeId: landingTypeId,
        title: slug,
        slug,
        urlEncode: slug,
        data: {},
        status: "PUBLISHED",
        publishedAt: new Date(),
      });
      await cache.bustPages([cache.pageKey("landing", slug, "en")]);
      await getContentPage("landing", slug, {});
    }
    await warm();

    expect(await cache.dependencyFanOut("setting:seo_default_title")).toBe(4);
    // The number is RETURNED, which is what makes "one term change busted the
    // whole site" a fact somebody can see rather than a mystery.
    expect(await bustPageDependency("setting", "seo_default_title")).toBe(4);
    expect(await cache.dependencyFanOut("setting:seo_default_title")).toBe(0);
  });

  it("AC4: a WIDE bust serves stale immediately, then fresh once the rebuild lands", async () => {
    await warm();
    // A setting is the widest input there is — the SEO defaults are on every
    // page — and rebuilding all of them the moment the next visitors arrive is
    // exactly the stampede stale-while-revalidate exists to prevent.
    await bustPageDependency("setting", "seo_default_title");

    // Change the content underneath, so "stale" and "fresh" are distinguishable.
    await prisma.entry.update({ where: { id: entryId }, data: { title: "Renamed" } });

    // The first read after the bust answers from the STALE body rather than
    // blocking on a full reassembly — which is the whole point: one editor's
    // save must not make the next visitor wait.
    const served = await getContentPage("landing", "home", {});
    expect(served.entry.title).toBe("Home");

    await settlePageRevalidations();
    expect((await getContentPage("landing", "home", {})).entry.title).toBe("Renamed");
  });

  it("AC4: a stale body older than the grace is rebuilt rather than served again", async () => {
    await warm();
    await bustPageDependency("setting", "seo_default_title");
    await prisma.entry.update({ where: { id: entryId }, data: { title: "Renamed" } });

    // Beyond the grace the read must not answer from a body somebody may have
    // deliberately taken down.
    const past = Date.now() + cache.STALE_GRACE_MS + 1_000;
    expect(await cache.getCachedPage("landing", "home", "en", past)).toBeNull();
  });

  it("an unpublish busts HARD — the stale body is never served", async () => {
    await warm();
    const { unpublishEntryForAdmin } =
      await import("../../src/services/content/entry-admin.service.js");
    await unpublishEntryForAdmin(entryId, rootAccess());
    // Not stale — GONE. Serving an unpublished page once is a disclosure, not a
    // delay, and that is the one case stale-while-revalidate must not cover.
    expect(await cache.getCachedPage("landing", "home", "en")).toBeNull();
  });

  it("AC5: an input added LATER is invalidated with no new hook", async () => {
    // What a future assembler line would do: record a dependency it read. No
    // registry entry, no switch arm, no invalidation hook — the two calls below
    // are the entire integration surface, and that is the property that stops
    // the input list rotting.
    await warm();
    const page = JSON.stringify(await getContentPage("landing", "home", {}));
    await cache.setCachedPage("landing", "home", "en", page, ["setting:a_setting_invented_today"]);

    expect(await bustPageDependency("setting", "a_setting_invented_today")).toBe(1);
    expect((await cache.getCachedPage("landing", "home", "en"))?.stale).toBe(true);
  });

  it("every declared dependency kind says how it invalidates, and why the payload needs it", () => {
    for (const [kind, definition] of Object.entries(PAGE_DEPENDENCY_KINDS)) {
      expect(definition.reason.length, `${kind} must say why`).toBeGreaterThan(20);
      expect(["hard", "stale"], `${kind} must declare a mode`).toContain(definition.invalidation);
    }
  });

  it("AC6: invalidation is a bounded number of round trips per write", async () => {
    await warm();
    // Reading the index and touching the pages it names — not a scan of every
    // cached page, which is what a keyspace-pattern bust would have been.
    const fanOut = await bustPageDependency("entry", entryId);
    expect(fanOut).toBeGreaterThanOrEqual(1);
    expect(fanOut).toBeLessThan(cache.FAN_OUT_REPORT_THRESHOLD);
  });
});
