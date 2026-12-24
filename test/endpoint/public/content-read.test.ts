import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";

const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { expectValidationError } = await import("../../helpers/contract.js");
const { createContentType, attachField } =
  await import("../../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../../src/repositories/content/content-field.repository.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { signPreviewToken } = await import("../../../src/lib/preview/preview-token.js");

/**
 * The CMS read contract the storefront renders from (M30 T30.10, #579).
 *
 * 🔴 THE NO-FALLBACK RULE IS THE ONE MOST EASILY BROKEN.
 *
 * M28 T28.5: a locale with no translation returns the documented not-available
 * response, never the default locale's content silently. Falling back is the
 * kind of "helpful" behaviour that passes every test written against a fully
 * translated fixture and ships a Persian storefront full of English — so the
 * assertions here are about the 404 and what it carries, not about the happy
 * translation.
 *
 * The refusal hands back `details.availableLocales`, which is what makes it
 * usable rather than merely correct: a client that asked for the wrong language
 * is told which ones exist, with each one's slug and text direction, and can
 * redirect instead of showing an error.
 *
 * ## A url-key is scoped to a locale, and that is why a bare fa key 404s
 *
 * `urlEncode` is unique per (type, locale) and the lookup filters on locale, so
 * the Persian entry's key resolves only when the request negotiates Persian —
 * through `?locale=fa` or through `Accept-Language`. A caller with no locale
 * hint at all gets the same not-available 404, carrying the alternatives. That
 * looks like a bug on first reading and is the design; S13 asserts the whole
 * matrix rather than one cell so the shape is visible.
 */

let app: FastifyInstance;
let landingId: string;
let headerId: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

const attach = (typeId: string, fieldId: string, sortOrder: number) =>
  attachField(typeId, { fieldId, sortOrder, required: false, labelOverride: null, group: null });

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();

  const landing = await createContentType({ key: "landing", name: "Landing", kind: "COLLECTION" });
  landingId = landing.id;
  const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
  const related = await createContentField({
    key: "related",
    label: "Related",
    type: "REFERENCE",
    config: { refContentTypeKey: "landing" },
  });
  await attach(landing.id, headline.id, 0);
  await attach(landing.id, related.id, 1);

  const header = await createContentType({ key: "header", name: "Header", kind: "SINGLETON" });
  headerId = header.id;
  const brand = await createContentField({ key: "brand", label: "Brand", type: "TEXT" });
  await attach(header.id, brand.id, 0);
});

interface EntryOverrides {
  status?: "DRAFT" | "PUBLISHED";
  locale?: string;
  translationGroupId?: string;
  data?: Prisma.InputJsonObject;
  title?: string;
  typeId?: string;
}

const entry = (slug: string, over: EntryOverrides = {}) =>
  prisma.entry.create({
    data: {
      contentTypeId: over.typeId ?? landingId,
      title: over.title ?? slug,
      slug,
      locale: over.locale ?? "en",
      status: over.status ?? "PUBLISHED",
      publishedAt: over.status === "DRAFT" ? null : new Date(),
      data: over.data ?? { headline: `Headline for ${slug}` },
      ...(over.translationGroupId ? { translationGroupId: over.translationGroupId } : {}),
    },
  });

const get = (url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, headers });

const configurePreview = () =>
  prisma.setting.create({
    data: {
      key: "content_preview_secret",
      group: "frontend",
      label: "preview secret",
      type: "TEXT",
      value: encryptSecret("test-preview-secret"),
    },
  });

interface NotAvailable {
  error: {
    code: string;
    message: string;
    details: { availableLocales: { locale: string; slug: string }[] };
  };
}

describe("GET /content/{typeKey} — a type's published entries", () => {
  it("S1 200 — only published entries, with paging metadata", async () => {
    await entry("one");
    await entry("two");
    await entry("hidden", { status: "DRAFT" });

    const res = await get("/content/landing");
    expect(res.statusCode).toBe(200);
    const body = res.json() as { entries: { slug: string }[]; total: number };
    expect(body.entries.map((e) => e.slug).sort()).toEqual(["one", "two"]);
    expect(body.total).toBe(2);
  });

  it("S2 404 — an unknown content type", async () => {
    const res = await get("/content/no-such-type");
    expect(res.statusCode).toBe(404);
    expect((res.json() as { error: { code: string } }).error.code).toBe("NOT_FOUND");
  });

  it("S3 200 — a type with nothing published is an empty list, not a 404", async () => {
    await entry("hidden", { status: "DRAFT" });
    const res = await get("/content/landing");
    expect(res.statusCode).toBe(200);
    expect(res.json() as { entries: unknown[]; total: number }).toMatchObject({
      entries: [],
      total: 0,
    });
  });
});

describe("GET /content/{typeKey}/{slug} — one entry", () => {
  it("S4 200 — the entry with its fields, blocks and resolved SEO", async () => {
    await entry("one");

    const res = await get("/content/landing/one");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-language"]).toBe("en");
    const body = res.json() as {
      slug: string;
      locale: string;
      fields: Record<string, unknown>;
      seo: { metaTitle: string };
    };
    expect(body).toMatchObject({ slug: "one", locale: "en" });
    expect(body.fields["headline"]).toBe("Headline for one");
    // SEO falls back to the title rather than being absent — a page with no
    // meta title is a page the search engine names itself.
    expect(body.seo.metaTitle).toBe("one");
  });

  it("S4a 200 — `updatedAt` is the row's last write, on the page and on the list", async () => {
    const row = await entry("one");
    const first = (await get("/content/landing/one")).json() as { updatedAt: string };
    expect(first.updatedAt).toBe(row.updatedAt.toISOString());

    const later = new Date(row.updatedAt.getTime() + 60_000);
    await prisma.entry.update({ where: { id: row.id }, data: { title: "One", updatedAt: later } });
    const page = (await get("/content/landing/one")).json() as { updatedAt: string };
    expect(page.updatedAt).toBe(later.toISOString());
    const list = (await get("/content/landing")).json() as { entries: { updatedAt: string }[] };
    expect(list.entries.map((e) => e.updatedAt)).toEqual([later.toISOString()]);
  });

  it("S5 404 — a draft, an unknown slug and an unknown type", async () => {
    await entry("draft-one", { status: "DRAFT" });
    for (const url of [
      "/content/landing/draft-one",
      "/content/landing/no-such-slug",
      "/content/no-such-type/one",
    ]) {
      expect((await get(url)).statusCode, url).toBe(404);
    }
  });

  it("S6 🔴 an unpublished reference resolves to null, never to a leaked title (AC 4)", async () => {
    const target = await entry("target", { status: "DRAFT", title: "UNANNOUNCED COLLABORATION" });
    await entry("host", { data: { headline: "Host", related: target.id } });

    const res = await get("/content/landing/host");
    expect(res.statusCode, "never a 500 — a dangling reference is ordinary").toBe(200);
    const body = res.json() as { fields: Record<string, unknown> };
    expect(body.fields["related"]).toBeNull();
    // Asserted over the whole body, not over the field: a leaked draft title
    // arrives inside a resolved object, and checking the field's shape would
    // miss a title carried beside it.
    expect(res.body).not.toContain("UNANNOUNCED COLLABORATION");
    expect(res.body).not.toContain(target.id);
  });

  it("S7 🔴 a locale with no translation is refused, never silently the default (AC 1)", async () => {
    await entry("one");

    const res = await get("/content/landing/one?locale=fa");
    expect(
      res.statusCode,
      "M28 T28.5: falling back would ship a Persian storefront full of English, and would pass every test written against a translated fixture",
    ).toBe(404);
    expect(res.headers["content-language"]).toBe("fa");
    const body = res.json() as NotAvailable;
    expect(body.error.code).toBe("NOT_FOUND");
    // The refusal is translated, and it carries what IS available so a client
    // can redirect rather than show an error.
    expect(body.error.details.availableLocales.map((l) => l.locale)).toEqual(["en"]);
  });

  it("S8 🔴 the refusal lists every sibling locale, with its own slug (AC 1)", async () => {
    const en = await entry("one");
    await entry("yek", { locale: "fa", translationGroupId: en.translationGroupId });

    const res = await get("/content/landing/one?locale=fa");
    // Still a 404: `one` is the English slug, and the Persian entry has its
    // own. The response hands the client the slug to go to, which is what makes
    // a refusal usable rather than merely correct.
    expect(res.statusCode).toBe(404);
    const body = res.json() as NotAvailable;
    expect(body.error.details.availableLocales.map((l) => `${l.locale}:${l.slug}`).sort()).toEqual([
      "en:one",
      "fa:yek",
    ]);
  });

  it("S9 🔴 the translated entry is served at its own slug (AC 1)", async () => {
    const en = await entry("one");
    await entry("yek", {
      locale: "fa",
      translationGroupId: en.translationGroupId,
      data: { headline: "تیتر" },
    });

    const res = await get("/content/landing/yek?locale=fa");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-language"]).toBe("fa");
    const body = res.json() as { locale: string; fields: Record<string, unknown> };
    expect(body.locale).toBe("fa");
    expect(body.fields["headline"]).toBe("تیتر");
  });

  it("S10 🔴 Accept-Language negotiates too, and an unknown locale degrades (AC 1)", async () => {
    await entry("one");

    const viaHeader = await get("/content/landing/one", { "accept-language": "fa" });
    expect(viaHeader.statusCode).toBe(404);
    expect(viaHeader.headers["content-language"]).toBe("fa");

    // An unknown locale is not a translation request — it degrades to the
    // default and serves, rather than 404ing on a language nobody has.
    const unknown = await get("/content/landing/one?locale=klingon");
    expect(unknown.statusCode).toBe(200);
    expect(unknown.headers["content-language"]).toBe("en");
  });
});

describe("a field that names a read permission (F-053)", () => {
  it("🔒 is absent from the public list and the public entry", async () => {
    // An operators' field. The panel's serialiser withholds it from an actor
    // without the permission; the public reader holds no permission at all.
    const note = await createContentField({ key: "staff_note", label: "Note", type: "TEXT" });
    await attach(landingId, note.id, 2);
    await prisma.contentTypeField.updateMany({
      where: { contentTypeId: landingId, fieldId: note.id },
      data: { readPermission: "content.edit" },
    });
    await entry("with-note", { data: { headline: "Open", staff_note: "OPERATOR-ONLY" } });

    const list = await get("/content/landing");
    const one = await get("/content/landing/with-note");
    expect(list.statusCode).toBe(200);
    expect(one.statusCode).toBe(200);
    expect(one.json().fields.headline).toBe("Open");
    expect(list.body).not.toContain("OPERATOR-ONLY");
    expect(one.body).not.toContain("OPERATOR-ONLY");
    expect(one.json().fields).not.toHaveProperty("staff_note");
  });

  it("🔴 a word only in the withheld field does not find the entry through ?q= (F-654)", async () => {
    // The list's full-text predicate reads the same `search_vector` as
    // `/search`. A hit is a yes/no answer about a value the reader is refused,
    // asked one word at a time.
    const note = await createContentField({ key: "staff_note", label: "Note", type: "TEXT" });
    await attach(landingId, note.id, 2);
    await prisma.contentTypeField.updateMany({
      where: { contentTypeId: landingId, fieldId: note.id },
      data: { readPermission: "content.edit" },
    });
    await entry("with-note", { data: { headline: "Open", staff_note: "zirconium" } });

    const hidden = await get("/content/landing?q=zirconium");
    expect(hidden.statusCode).toBe(200);
    expect(hidden.json()).toMatchObject({ entries: [], total: 0 });
    // The control: the readable field still finds it.
    const open = await get("/content/landing?q=open");
    expect(open.json().entries.map((e: { slug: string }) => e.slug)).toEqual(["with-note"]);
  });
});

describe("a role-restricted entry or a template on the public list (F-053)", () => {
  it.each([
    ["the plain list", {}],
    ["a pinning type's list", { engagement: { pinning: true } }],
  ] as const)("🔒 is absent from %s", async (_branch, config) => {
    // A pinning type, a filter, a term or a search takes the SQL branch, which
    // applied neither the role restriction nor the template rule.
    await prisma.contentType.update({
      where: { id: landingId },
      data: { config: config as Prisma.InputJsonObject },
    });
    await entry("open");
    const staff = await entry("staff-only");
    await prisma.entry.update({
      where: { id: staff.id },
      data: { visibleToRoleIds: ["role_that_nobody_holds"] },
    });
    const template = await entry("a-template", { status: "DRAFT" });
    await prisma.entry.update({ where: { id: template.id }, data: { isTemplate: true } });

    const res = await get("/content/landing");
    expect(res.statusCode).toBe(200);
    expect(res.json().entries.map((e: { slug: string }) => e.slug)).toEqual(["open"]);
    expect(res.json().total).toBe(1);
  });
});

describe("GET /content/{typeKey}/by-url/{urlEncode} — the public url-key", () => {
  it("S11 200 — resolves the same entry as the slug route", async () => {
    const row = await entry("one");

    const byUrl = await get(`/content/landing/by-url/${row.urlEncode}`);
    const bySlug = await get("/content/landing/one");
    expect(byUrl.statusCode).toBe(200);
    expect((byUrl.json() as { id: string }).id).toBe((bySlug.json() as { id: string }).id);
  });

  it("S12 404 — an unknown url-key (AC 2)", async () => {
    const res = await get("/content/landing/by-url/no-such-url-key");
    expect(res.statusCode).toBe(404);
    expect((res.json() as { error: { code: string } }).error.code).toBe("NOT_FOUND");
  });

  it("S13 🔴 the key resolves for every seeded locale, and is scoped to one (AC 2)", async () => {
    const en = await entry("one");
    const fa = await entry("yek", {
      locale: "fa",
      translationGroupId: en.translationGroupId,
      data: { headline: "تیتر" },
    });
    expect(en.urlEncode, "the two locales have distinct keys").not.toBe(fa.urlEncode);

    // The whole matrix, because one cell of it reads as a bug on its own.
    const cases: [string, string, number, string | null][] = [
      ["en key, no locale hint", `/content/landing/by-url/${en.urlEncode}`, 200, "one"],
      ["en key, ?locale=en", `/content/landing/by-url/${en.urlEncode}?locale=en`, 200, "one"],
      ["fa key, ?locale=fa", `/content/landing/by-url/${fa.urlEncode}?locale=fa`, 200, "yek"],
      // A url-key is unique per (type, locale) and the lookup filters on
      // locale, so a Persian key with no locale hint is "not available in the
      // language you asked for" — carrying the alternatives, like every other
      // no-translation refusal.
      ["fa key, no locale hint", `/content/landing/by-url/${fa.urlEncode}`, 404, null],
      ["en key, ?locale=fa", `/content/landing/by-url/${en.urlEncode}?locale=fa`, 404, null],
    ];
    for (const [what, url, status, slug] of cases) {
      const res = await get(url);
      expect(res.statusCode, what).toBe(status);
      if (slug) expect((res.json() as { slug: string }).slug, what).toBe(slug);
    }

    // And a Persian browser following a bare link does reach the Persian page,
    // which is what stops the scoping being a trap.
    const viaHeader = await get(`/content/landing/by-url/${fa.urlEncode}`, {
      "accept-language": "fa",
    });
    expect(viaHeader.statusCode).toBe(200);
    expect((viaHeader.json() as { slug: string }).slug).toBe("yek");
  });
});

describe("GET /content/singletons/{key} — the one-of-a-kind entries", () => {
  it("S14 200 — a published singleton", async () => {
    await entry("header", { typeId: headerId, data: { brand: "The House" } });

    const res = await get("/content/singletons/header");
    expect(res.statusCode).toBe(200);
    expect((res.json() as { fields: Record<string, unknown> }).fields["brand"]).toBe("The House");
  });

  it("S15 404 — a singleton with nothing published, and a non-singleton type", async () => {
    expect((await get("/content/singletons/header")).statusCode).toBe(404);
    // `landing` is a COLLECTION. Asking for it here is a category error, and
    // answering it would give a second address to every collection entry.
    expect((await get("/content/singletons/landing")).statusCode).toBe(404);
  });
});

describe("GET /content/{typeKey}/{slug}/breadcrumb — the trail", () => {
  it("S16 200 — an entry with no parent is a one-step trail", async () => {
    await entry("one");

    const res = await get("/content/landing/one/breadcrumb");
    expect(res.statusCode).toBe(200);
    const body = res.json() as { trail: { kind: string; slug: string }[] };
    expect(body.trail).toEqual([{ kind: "entry", key: "landing", slug: "one", title: "one" }]);
  });

  it("S17 404 — a draft and an unknown slug", async () => {
    await entry("draft-one", { status: "DRAFT" });
    expect((await get("/content/landing/draft-one/breadcrumb")).statusCode).toBe(404);
    expect((await get("/content/landing/no-such/breadcrumb")).statusCode).toBe(404);
  });

  it("🔴 F-396 S20 200 — a draft ancestor in the tree cuts the trail there, and the nodes below it stay", async () => {
    const docs = await prisma.contentType.create({
      data: {
        key: "docs",
        name: "docs",
        kind: "COLLECTION",
        isRoutable: true,
        config: { hierarchy: { enabled: true, maxDepth: 5 } },
      },
    });
    let path = "/";
    let parentId: string | null = null;
    for (const [depth, slug] of ["root", "draft", "section", "leaf"].entries()) {
      const draft = slug === "draft";
      const row = await prisma.entry.create({
        data: {
          contentTypeId: docs.id,
          title: slug,
          slug,
          urlEncode: slug,
          locale: "en",
          data: {},
          status: draft ? "DRAFT" : "PUBLISHED",
          publishedAt: draft ? null : new Date(),
        },
      });
      path = `${path}${row.id}/`;
      await prisma.entry.update({ where: { id: row.id }, data: { parentId, path, depth } });
      parentId = row.id;
    }

    const res = await get("/content/docs/leaf/breadcrumb");
    expect(res.statusCode).toBe(200);
    const slugs = (res.json() as { trail: { slug: string }[] }).trail.map((node) => node.slug);
    // Not `["leaf"]`, which is what an empty chain gives: the draft is a hole,
    // and the climb by reference field cuts at a hole rather than emptying.
    expect(slugs).toEqual(["section", "leaf"]);
  });
});

describe("GET /content/{typeKey}/{slug}/page — the composed page", () => {
  it("S18 200 — the entry, composed, in one request", async () => {
    await entry("one");

    const res = await get("/content/landing/one/page");
    expect(res.statusCode).toBe(200);
    const body = res.json() as { entry: { slug: string } };
    expect(body.entry.slug).toBe("one");
  });

  it("S19 404 — a draft page is not composed for a visitor", async () => {
    await entry("draft-one", { status: "DRAFT" });
    expect((await get("/content/landing/draft-one/page")).statusCode).toBe(404);
  });

  it("S20 🔴 the composed page obeys the no-fallback rule too (AC 1)", async () => {
    await entry("one");

    const res = await get("/content/landing/one/page?locale=fa");
    expect(
      res.statusCode,
      "the composed page is a second reader of the same entry, and a fallback here would undo the refusal on the detail route",
    ).toBe(404);
    expect(res.headers["content-language"]).toBe("fa");
  });
});

describe("GET /content/{typeKey}/{slug}/related — what else was saved", () => {
  it("S21 200 — an empty set with the support floor stated", async () => {
    await entry("one");

    const res = await get("/content/landing/one/related");
    expect(res.statusCode).toBe(200);
    // The floor is on the wire because a client showing "no related items"
    // should be able to tell "nobody has saved this yet" from "not enough
    // people have saved it for us to say".
    expect(res.json()).toMatchObject({ related: [], supportFloor: expect.any(Number) });
  });

  it("S22 404 — a draft and an unknown slug", async () => {
    await entry("draft-one", { status: "DRAFT" });
    expect((await get("/content/landing/draft-one/related")).statusCode).toBe(404);
    expect((await get("/content/landing/no-such/related")).statusCode).toBe(404);
  });
});

describe("POST /content/{typeKey}/{slug}/depth — the read-depth beacon", () => {
  it("S23 204 — a beacon is accepted and answers nothing", async () => {
    await entry("one");

    const res = await app.inject({
      method: "POST",
      url: "/content/landing/one/depth",
      payload: { dwellSeconds: 5, scrollDepth: 50 },
    });
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
  });

  it("S24 🔴 a beacon delivered twice leaves the same state as one (round-trip)", async () => {
    await entry("one");
    const send = (payload: Record<string, number>) =>
      app.inject({ method: "POST", url: "/content/landing/one/depth", payload });

    await send({ dwellSeconds: 5, scrollDepth: 50 });
    await send({ dwellSeconds: 5, scrollDepth: 50 });
    await send({ dwellSeconds: 3, scrollDepth: 20 });

    // The unload transport makes duplication and reordering routine, so the
    // stored figure is the MAXIMUM ever claimed rather than the latest — a
    // beacon arriving late must not shrink what a reader actually read.
    const visits = await prisma.entryVisit.findMany({ where: {} });
    for (const visit of visits) {
      if (visit.scrollDepth !== null) expect(visit.scrollDepth).toBe(50);
      if (visit.dwellSeconds !== null) expect(visit.dwellSeconds).toBe(5);
    }
  });

  it("S25 400 — figures outside the declared bounds are refused, not clamped silently", async () => {
    await entry("one");
    const res = await app.inject({
      method: "POST",
      url: "/content/landing/one/depth",
      payload: { scrollDepth: 5000 },
    });
    expectValidationError(res, "scrollDepth");
  });

  it("S26 404 — a beacon for a draft or an unknown slug", async () => {
    await entry("draft-one", { status: "DRAFT" });
    for (const slug of ["draft-one", "no-such-slug"]) {
      const res = await app.inject({
        method: "POST",
        url: `/content/landing/${slug}/depth`,
        payload: { dwellSeconds: 5 },
      });
      expect(res.statusCode, slug).toBe(404);
    }
  });
});

describe("GET /content/{typeKey}/{slug}/preview — the signed draft", () => {
  const tokenFor = (entryId: string, slug: string, ttlMs: number) =>
    signPreviewToken({ entryId, slug, ttlMs }, "test-preview-secret");

  it("S27 🔴 a valid token returns the draft, uncached (AC 3)", async () => {
    await configurePreview();
    const draft = await entry("secret-draft", { status: "DRAFT" });

    const res = await get(
      `/content/landing/secret-draft/preview?token=${encodeURIComponent(tokenFor(draft.id, "secret-draft", 15 * 60 * 1000))}`,
    );
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { entry: { slug: string } }).entry.slug).toBe("secret-draft");
    // Uncached, because a cached draft is a draft served to somebody with no
    // token once the cache is warm.
    expect(res.headers["cache-control"]).toContain("no-store");
  });

  it("S28 🔴 no token, a tampered token and an expired token all fail (AC 3)", async () => {
    await configurePreview();
    const draft = await entry("secret-draft", { status: "DRAFT" });
    const valid = tokenFor(draft.id, "secret-draft", 15 * 60 * 1000);
    // One byte of the signature, so the payload still parses and only the HMAC
    // disagrees — a truncated token would be refused by the shape check and
    // would prove nothing about the signature.
    const tampered = `${valid.slice(0, -1)}${valid.at(-1) === "A" ? "B" : "A"}`;
    const expired = tokenFor(draft.id, "secret-draft", -1000);

    const cases: [string, string][] = [
      ["no token", "/content/landing/secret-draft/preview"],
      [
        "a tampered signature",
        `/content/landing/secret-draft/preview?token=${encodeURIComponent(tampered)}`,
      ],
      [
        "an expired token",
        `/content/landing/secret-draft/preview?token=${encodeURIComponent(expired)}`,
      ],
      [
        "a token for another entry",
        `/content/landing/secret-draft/preview?token=${encodeURIComponent(tokenFor(draft.id, "other-slug", 60_000))}`,
      ],
    ];
    for (const [what, url] of cases) {
      const res = await get(url);
      expect(res.statusCode, what).toBe(401);
      // Identical refusals: which of the four went wrong is not a visitor's
      // business, and telling them would say whether the slug is a real draft.
      expect(res.json(), what).toMatchObject({ error: { code: "UNAUTHORIZED" } });
    }
  });

  it("S29 🔴 the draft stays 404 on every public address while the token works (AC 3)", async () => {
    await configurePreview();
    const draft = await entry("secret-draft", { status: "DRAFT" });
    const token = encodeURIComponent(tokenFor(draft.id, "secret-draft", 15 * 60 * 1000));

    // The token opens one door, not the building.
    for (const url of [
      "/content/landing/secret-draft",
      "/content/landing/secret-draft/page",
      `/content/landing/by-url/${draft.urlEncode}`,
    ]) {
      expect((await get(url)).statusCode, url).toBe(404);
    }
    expect((await get(`/content/landing/secret-draft/preview?token=${token}`)).statusCode).toBe(
      200,
    );
  });

  it("S30 401 — preview is refused entirely when no secret is configured", async () => {
    const draft = await entry("secret-draft", { status: "DRAFT" });
    const res = await get(
      `/content/landing/secret-draft/preview?token=${encodeURIComponent(tokenFor(draft.id, "secret-draft", 60_000))}`,
    );
    // A shop that never turned preview on has no preview, and a token minted
    // against a guessed secret must not become one.
    expect(res.statusCode).toBe(401);
  });
});
