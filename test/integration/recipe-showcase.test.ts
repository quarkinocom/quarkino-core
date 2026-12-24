import { beforeAll, describe, expect, it, vi } from "vitest";
import { bootstrapInstance } from "../../src/data/bootstrap/bootstrap.js";
import { applyRecipe, removeRecipe } from "../../src/recipes/engine.js";
import { loadFirstPartyRecipe } from "../../src/recipes/first-party.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  ERASED_ACCOUNTS,
  FACTS_STATED,
  expectIdempotent,
  expectRemovedWithoutTrace,
  liveAccounts,
} from "../helpers/recipe-parity.js";
import { fingerprint } from "../helpers/table-fingerprint.js";
import { composeFirstParty } from "../helpers/composition.js";
import { useLocalMedia } from "../helpers/local-media.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

// The recipes here name placeholder images, which are stored when they are (#192).
useLocalMedia();

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/**
 * The `showcase` recipe (M71 T71.9): the engine's demonstrations on top of
 * `corporate-site`. Each case asserts that a feature is SET UP the way the
 * feature's own tests exercise it (M14 relations, M35 specs, M18 albums, M22
 * cases, M24 UGC, M27 translation groups), not the words it is set up with.
 */

const showcase = () => loadFirstPartyRecipe("showcase")!;

beforeAll(async () => {
  await resetDatabase();
  const installed = await bootstrapInstance(
    prisma,
    { owner: { email: "owner@install.example.test" } },
    { modules: "all" },
  );
  if (installed.alreadyBootstrapped) throw new Error("expected a fresh instance");
  expect(installed.sync.ok, JSON.stringify(installed.sync.failed)).toBe(true);
  await applyRecipe(loadFirstPartyRecipe("corporate-site")!, { modules: "all" });
}, 120_000);

describe("the showcase recipe (M71 T71.9)", () => {
  it("sets up every demonstration it names", async () => {
    await applyRecipe(showcase(), { modules: "all" });
    try {
      // Relations: an offering inherits through its course and sits under its
      // campus; an author lists the articles that name her.
      const offering = await prisma.contentType.findUniqueOrThrow({
        where: { key: "demo_offering" },
      });
      expect(offering.config).toEqual({
        inheritsFrom: { fieldKey: "demo_course" },
        breadcrumbParentField: "demo_campus",
      });
      const edges = await prisma.entryReference.findMany({
        where: { fromEntry: { locale: "en" } },
        select: { fieldKey: true, toEntry: { select: { slug: true } } },
        orderBy: [{ fieldKey: "asc" }],
      });
      expect(edges.map((edge) => [edge.fieldKey, edge.toEntry.slug])).toEqual([
        ["demo_author", "demo-jane"],
        ["demo_author", "demo-jane"],
        ["demo_campus", "demo-online"],
        ["demo_course", "demo-web-design"],
      ]);

      // Specs: a filled-in sheet with one key switched off for this entry.
      const sheet = await prisma.entrySpec.findFirstOrThrow({
        where: { entry: { slug: "demo-web-design", contentType: { key: "demo_spec_course" } } },
        include: { entry: { include: { specValues: true } } },
      });
      expect(sheet.disabledKeyIds).toHaveLength(1);
      expect(sheet.entry.specValues).toHaveLength(6);

      // Albums: one per gate, the public one holding a picture.
      const albums = await prisma.contentFieldDefinition.findMany({
        where: { type: "ALBUM", key: { in: ["gallery_photos", "attachments", "resources"] } },
        select: { key: true, config: true },
        orderBy: { key: "asc" },
      });
      expect(
        albums.map((album) => [album.key, (album.config as { access: string }).access]),
      ).toEqual([
        ["attachments", "members"],
        ["gallery_photos", "public"],
        ["resources", "lead"],
      ]);

      // Cases: a service a request is opened against, through a published intake form.
      const service = await prisma.contentType.findUniqueOrThrow({
        where: { key: "case_service" },
      });
      const intake = (service.config as { case: { enabled: boolean; formSlug: string } }).case;
      expect(intake.enabled).toBe(true);
      expect(
        (await prisma.form.findUniqueOrThrow({ where: { slug: intake.formSlug } })).status,
      ).toBe("PUBLISHED");

      // UGC: an approved review, one awaiting moderation, and an approved
      // comment with an approved reply under it.
      const posts = await prisma.ugcPost.findMany({
        select: { kind: true, status: true, rating: true, parentId: true },
        orderBy: [{ kind: "asc" }, { createdAt: "asc" }],
      });
      expect(
        posts.map((post) => [post.kind, post.status, post.rating, post.parentId !== null]),
      ).toEqual([
        ["REVIEW", "APPROVED", 5, false],
        ["REVIEW", "PENDING", 3, false],
        ["COMMENT", "APPROVED", null, false],
        ["COMMENT", "APPROVED", null, true],
      ]);

      // Translation: every routable page has a Persian sister in its group.
      const routable = await prisma.entry.findMany({
        where: { contentType: { isRoutable: true }, deletedAt: null },
        select: { locale: true, translationGroupId: true },
      });
      const english = routable.filter((entry) => entry.locale === "en");
      const persian = routable.filter((entry) => entry.locale === "fa");
      expect(persian).toHaveLength(english.length);
      expect(new Set(persian.map((entry) => entry.translationGroupId))).toEqual(
        new Set(english.map((entry) => entry.translationGroupId)),
      );
    } finally {
      expect((await removeRecipe("showcase")).complete).toBe(true);
    }
  }, 60_000);

  it("🔒 is a demo: refused in production unless the operator allows it", async () => {
    const before = await fingerprint(prisma);
    const refused = await applyRecipe(showcase(), { modules: "all", nodeEnv: "production" }).then(
      () => null,
      (error: unknown) => error as Error,
    );
    expect(refused?.message).toMatch(/Refusing to apply "showcase" in production/);
    expect(await fingerprint(prisma)).toBe(before);
  });

  it("changes nothing when applied a second time (AC5)", async () => {
    await expectIdempotent(prisma, showcase(), { modules: "all" });
    expect((await removeRecipe("showcase")).complete).toBe(true);
  }, 60_000);

  it("applied then removed, leaves the rows as it found them, its accounts erased (AC6)", async () => {
    const accounts = await liveAccounts(prisma);
    await expectRemovedWithoutTrace(
      prisma,
      showcase(),
      { modules: "all" },
      { ...ERASED_ACCOUNTS, ...FACTS_STATED },
    );
    expect(await liveAccounts(prisma)).toEqual(accounts);
  }, 60_000);
});
