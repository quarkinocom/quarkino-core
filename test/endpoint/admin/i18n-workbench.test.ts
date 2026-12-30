import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  asAdmin,
  asAdminWithCapability,
  asOperatorIn,
  asUser,
  giveSystemRole,
} from "../../helpers/actors.js";
import { expectPersisted, expectRowCount } from "../../helpers/round-trip.js";

/**
 * T30.63 — the translation workbench (#632), the three `/admin/i18n` routes.
 *
 * ## Already covered elsewhere — referenced, not repeated
 *
 * `test/integration/admin-i18n-ux.test.ts` (M28 T28.9) is thorough and carries
 * nearly all of AC 5: each translatable field with its source, per-locale
 * values and enabled locales; a multi-field atomic upsert reflected on re-read;
 * an unregistered `entityType` refused with 404 and an unregistered field with
 * 422; coverage identifying the entities missing a field; the per-entityType
 * capability enforced (a wrong-capability admin gets 403); the same working for
 * any registered model with no new endpoint; option-value parity on a
 * json-labels field; and a write to a disabled locale refused with 422.
 *
 * This file adds the two things it does not do: assert against the translation
 * ROWS rather than against a re-read through the same endpoint, and cover the
 * unauthenticated class, which that file never exercises.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { bustLocaleConfig } = await import("../../../src/services/i18n/locale-settings.js");

describe("admin i18n workbench (T30.63)", () => {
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

  async function superAdmin(): Promise<string> {
    const user = await prisma.user.create({
      data: { email: `sa-${Math.random().toString(36).slice(2)}@x.co`, role: "ADMIN" },
    });
    await giveSystemRole(user.id, "super_admin");
    return `access_token=${app.jwt.sign({ userId: user.id })}`;
  }

  async function makeTerm(name: string, slug: string) {
    const taxonomy = await prisma.taxonomy.create({
      data: { key: `k-${slug}`, name: "Cat", hierarchical: true, contentTypeKeys: [] },
    });
    return prisma.term.create({
      data: { taxonomyId: taxonomy.id, name, slug, path: "/", depth: 0 },
    });
  }

  // ───────────────────────────────────────────────────────────────────────────
  describe("PUT /admin/i18n/translatable/{entityType}/{id} — writing a locale", () => {
    it("S1 200 — the round-trip lands in the translation rows, one per field", async () => {
      // The M28 suite proves the write by reading it back through the same
      // endpoint. That is a round-trip through one code path: a mapper that
      // stored nothing and cached the submitted values would satisfy it. This
      // asserts the rows themselves, keyed the way the unique index is.
      const cookie = await superAdmin();
      const term = await makeTerm("Shoes", "shoes");

      const res = await app.inject({
        method: "PUT",
        url: `/admin/i18n/translatable/term/${term.id}`,
        headers: { cookie },
        payload: { locale: "fa", values: { name: "کفش", description: "پاپوش" } },
      });
      expect(res.statusCode).toBe(200);

      await expectPersisted(
        "translation",
        { entityType: "term", entityId: term.id, field: "name", locale: "fa" },
        { value: "کفش" },
      );
      await expectPersisted(
        "translation",
        { entityType: "term", entityId: term.id, field: "description", locale: "fa" },
        { value: "پاپوش" },
      );
      // Two fields, two rows — not one row carrying a blob.
      await expectRowCount("translation", { entityId: term.id }, 2);
    });

    it("S2 200 — a second write to the same field updates its row rather than adding one", async () => {
      // The unique index is `(entityType, entityId, field, locale)`. An upsert
      // that inserted instead would leave two rows for one field and the read
      // would pick whichever the query ordered first — a translation that
      // changes back on its own.
      const cookie = await superAdmin();
      const term = await makeTerm("Shoes", "shoes");
      const url = `/admin/i18n/translatable/term/${term.id}`;
      await app.inject({
        method: "PUT",
        url,
        headers: { cookie },
        payload: { locale: "fa", values: { name: "کفش" } },
      });
      await app.inject({
        method: "PUT",
        url,
        headers: { cookie },
        payload: { locale: "fa", values: { name: "پوتین" } },
      });

      await expectRowCount("translation", { entityId: term.id, field: "name", locale: "fa" }, 1);
      await expectPersisted(
        "translation",
        { entityType: "term", entityId: term.id, field: "name", locale: "fa" },
        { value: "پوتین" },
      );
    });

    it("S3 422 — a field the registry does not mark translatable writes nothing", async () => {
      // M28 proves the 422. What it does not assert is that the refusal wrote
      // nothing — a partially applied multi-field write is the state an operator
      // cannot see, because the screen shows what they typed either way.
      //
      // 🔴 What this proves and does NOT prove. The atomicity here comes from
      // VALIDATE-BEFORE-WRITE, not from the transaction: every field is checked
      // against the registry before `upsertTranslations` is called at all.
      // Measured — replacing that function's `$transaction` with a plain
      // `Promise.all` reddens nothing in this file, because no scenario reaches
      // a write that fails halfway.
      //
      // So the transaction is real defence against a mid-write database failure
      // and this bundle does not cover it. Exercising it needs an injected
      // failure between two upserts, which is a unit concern rather than an
      // endpoint one; recorded here so the gap is stated rather than implied.
      const cookie = await superAdmin();
      const term = await makeTerm("Shoes", "shoes");
      const res = await app.inject({
        method: "PUT",
        url: `/admin/i18n/translatable/term/${term.id}`,
        headers: { cookie },
        payload: { locale: "fa", values: { name: "کفش", slug: "no" } },
      });
      expect(res.statusCode).toBe(422);
      // `name` was valid and travelled in the same request. Nothing landed.
      await expectRowCount("translation", { entityId: term.id }, 0);
    });

    it("S4 404 — an entityType the registry does not declare", async () => {
      const cookie = await superAdmin();
      const res = await app.inject({
        method: "PUT",
        url: `/admin/i18n/translatable/widget/anything`,
        headers: { cookie },
        payload: { locale: "fa", values: { name: "x" } },
      });
      expect(res.statusCode).toBe(404);
      await expectRowCount("translation", {}, 0);
    });

    it("S5 401 — no cookie, and nothing is written", async () => {
      const term = await makeTerm("Shoes", "shoes");
      const res = await app.inject({
        method: "PUT",
        url: `/admin/i18n/translatable/term/${term.id}`,
        payload: { locale: "fa", values: { name: "کفش" } },
      });
      expect(res.statusCode).toBe(401);
      await expectRowCount("translation", {}, 0);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET /admin/i18n/translatable/{entityType}/{id} — reading a record's fields", () => {
    it("S1 200 — the source text and the per-locale values, from the rows", async () => {
      const cookie = await superAdmin();
      const term = await makeTerm("Shoes", "shoes");
      await prisma.translation.create({
        data: { entityType: "term", entityId: term.id, field: "name", locale: "fa", value: "کفش" },
      });

      const res = await app.inject({
        method: "GET",
        url: `/admin/i18n/translatable/term/${term.id}`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        fields: { field: string; source: string; values: Record<string, string> }[];
      };
      const name = body.fields.find((f) => f.field === "name")!;
      // The row was written directly, so a pass here is the endpoint READING
      // the table rather than echoing an earlier write of its own.
      expect(name).toMatchObject({ source: "Shoes", values: { fa: "کفش" } });
    });

    it("S2 404 — an entityType the registry does not declare", async () => {
      const cookie = await superAdmin();
      const res = await app.inject({
        method: "GET",
        url: `/admin/i18n/translatable/widget/anything`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(404);
    });

    it("S3 401 — no cookie", async () => {
      const term = await makeTerm("Shoes", "shoes");
      const res = await app.inject({
        method: "GET",
        url: `/admin/i18n/translatable/term/${term.id}`,
      });
      expect(res.statusCode).toBe(401);
    });

    it("S4 200 — an entry, translated as whole rows, answers its group and no field (#1328)", async () => {
      const cookie = await superAdmin();
      const type = await prisma.contentType.create({
        data: { key: "note", name: "Note", kind: "COLLECTION" },
      });
      const entry = await prisma.entry.create({
        data: { contentTypeId: type.id, title: "First", slug: "first", data: {} },
      });
      const sister = await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: "Primo",
          slug: "primo",
          locale: "it",
          translationGroupId: entry.translationGroupId,
          data: {},
        },
      });

      const res = await app.inject({
        method: "GET",
        url: `/admin/i18n/translatable/entry/${entry.id}`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        entityType: string;
        id: string;
        enabledLocales: string[];
        defaultLocale: string;
        fields: unknown[];
        sisterhood: { groupId: string; entries: { id: string; locale: string; title: string }[] };
      };
      expect(body).toMatchObject({ entityType: "entry", id: entry.id, fields: [] });
      expect(body.enabledLocales).toContain(body.defaultLocale);
      expect(body.sisterhood.groupId).toBe(entry.translationGroupId);
      expect(body.sisterhood.entries.map((e) => [e.id, e.locale, e.title]).sort()).toEqual(
        [
          [entry.id, entry.locale, "First"],
          [sister.id, "it", "Primo"],
        ].sort(),
      );
    });

    it("S5 404 — an entry that does not exist", async () => {
      const cookie = await superAdmin();
      const res = await app.inject({
        method: "GET",
        url: `/admin/i18n/translatable/entry/00000000-0000-4000-8000-000000000000`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(404);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET /admin/i18n/translatable — the kinds the caller may translate (#222)", () => {
    const typesOf = async (cookie?: string) => {
      const res = await app.inject({
        method: "GET",
        url: "/admin/i18n/translatable",
        headers: cookie ? { cookie } : {},
      });
      return { res, types: (res.json().types ?? []) as { entityType: string }[] };
    };

    it("🔴 S5 200 — says which languages are on to whoever may translate and not manage them (#368)", async () => {
      for (const [key, value] of [
        ["i18n_active_locales", JSON.stringify(["fa", "en"])],
        ["i18n_default_locale", "fa"],
      ] as const) {
        await prisma.setting.create({
          data: { key, value, group: "locales", label: key, type: "TEXT" },
        });
      }
      await bustLocaleConfig();
      const { cookie } = await asAdminWithCapability(app, ["taxonomy:manage"]);
      const { res } = await typesOf(cookie);
      expect(res.json().locales).toEqual([
        { code: "fa", name: "Persian", nativeName: "فارسی", direction: "rtl", default: true },
        { code: "en", name: "English", nativeName: "English", direction: "ltr", default: false },
      ]);
      // Whoever writes the system's messages has no kind of record, and the languages.
      const words = await asAdminWithCapability(app, ["messages:manage"]);
      expect((await typesOf(words.cookie)).res.json()).toMatchObject({
        types: [],
        locales: [{ code: "fa" }, { code: "en" }],
      });
      const neither = await asAdminWithCapability(app, ["realtime:view"]);
      expect((await typesOf(neither.cookie)).res.json()).toEqual({ types: [], locales: [] });
      // The full read, and the write, stay with whoever manages the languages.
      const full = await app.inject({
        method: "GET",
        url: "/admin/i18n/locales",
        headers: { cookie: cookie! },
      });
      expect(full.statusCode).toBe(403);
    });

    it("🔴 S1 200 — answers a kind exactly when the coverage report does not refuse it", async () => {
      const { types } = await typesOf(await superAdmin());
      expect(types).toContainEqual({
        entityType: "term",
        translatedAs: "fields",
        fields: [
          { field: "name", kind: "text" },
          { field: "description", kind: "text" },
        ],
      });
      expect(types).toContainEqual({ entityType: "entry", translatedAs: "rows", fields: [] });
      // Translated only by its own service: this surface answers 404 for it.
      expect(types.map((type) => type.entityType)).not.toContain("division");

      const narrow = await asAdminWithCapability(app, ["taxonomy:manage"]);
      const mine = (await typesOf(narrow.cookie)).types.map((type) => type.entityType);
      expect(mine).toEqual(["taxonomy", "term"]);
      for (const { entityType } of types.filter((type) => type.entityType !== "entry")) {
        const coverage = await app.inject({
          method: "GET",
          url: `/admin/i18n/coverage?entityType=${entityType}&locale=fa`,
          headers: { cookie: narrow.cookie },
        });
        expect(coverage.statusCode, entityType).toBe(mine.includes(entityType) ? 200 : 403);
      }
    });

    it("S2 401 — no cookie; 403 — a customer", async () => {
      expect((await typesOf()).res.statusCode).toBe(401);
      expect((await typesOf((await asUser(app)).cookie)).res.statusCode).toBe(403);
    });
  });

  describe("GET /admin/i18n/coverage — what is still untranslated", () => {
    it("S1 200 — the counts match the translation rows, not an earlier API call (AC5)", async () => {
      // AC 5 says the report's counts must match the translation rows. The M28
      // scenario writes through the API and compares the report to what it
      // wrote, which cannot separate "the report counts rows" from "the report
      // counts what this suite did". Here the rows are written directly.
      const cookie = await superAdmin();
      const shoes = await makeTerm("Shoes", "shoes");
      const bags = await makeTerm("Bags", "bags");
      const hats = await makeTerm("Hats", "hats");
      await prisma.translation.createMany({
        data: [
          { entityType: "term", entityId: shoes.id, field: "name", locale: "fa", value: "کفش" },
          { entityType: "term", entityId: hats.id, field: "name", locale: "fa", value: "کلاه" },
        ],
      });

      const res = await app.inject({
        method: "GET",
        url: `/admin/i18n/coverage?entityType=term&locale=fa`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { total: number; translated: number; missing: { id: string }[] };
      // Named, so a list of gaps is readable without a read per row (#222).
      expect(body.missing).toMatchObject([{ id: bags.id, name: "Bags", missingFields: ["name"] }]);
      expect(body).toMatchObject({ total: 3, translated: 2 });
      expect(body.missing.map((m) => m.id)).toEqual([bags.id]);
    });

    it("S2 200 — a locale nobody has translated reports everything missing", async () => {
      // The empty case, which is the one an operator sees on the day a locale is
      // added. `translated: 0` and a full `missing` list is the honest answer; a
      // report that returned nothing at all would read as "there is nothing to
      // do".
      const cookie = await superAdmin();
      await makeTerm("Shoes", "shoes");
      await makeTerm("Bags", "bags");

      const res = await app.inject({
        method: "GET",
        url: `/admin/i18n/coverage?entityType=term&locale=fa`,
        headers: { cookie },
      });
      const body = res.json() as { total: number; translated: number; missing: unknown[] };
      expect(body).toMatchObject({ total: 2, translated: 0 });
      expect(body.missing).toHaveLength(2);
    });

    it("S3 400 — the query parameters are required", async () => {
      const cookie = await superAdmin();
      const res = await app.inject({
        method: "GET",
        url: `/admin/i18n/coverage`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(400);
    });

    it("S4 401 — no cookie", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/admin/i18n/coverage?entityType=term&locale=fa`,
      });
      expect(res.statusCode).toBe(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET/PUT /admin/i18n/translatable/setting/{key} and GET /admin/i18n/coverage — a developer-only setting (F-045)", () => {
    // `instance_display_name` sits in the `instance` group, behind
    // `instance:manage`. The workbench asked only for `settings:manage`, the
    // capability of the `setting` type as a whole, so the label of a setting
    // the operator cannot even see could be read and rewritten there.
    async function settings() {
      await prisma.setting.create({
        data: {
          key: "instance_display_name",
          group: "instance",
          label: "Owner only",
          type: "TEXT",
        },
      });
      await prisma.setting.create({
        data: { key: "site_title", group: "general", label: "Site title", type: "TEXT" },
      });
    }

    it("🔴 is not found to an operator without the group's capability, and nothing is written", async () => {
      await settings();
      const { cookie } = await asAdmin(app, ["settings:manage"]);

      const read = await app.inject({
        method: "GET",
        url: "/admin/i18n/translatable/setting/instance_display_name",
        headers: { cookie },
      });
      expect(read.statusCode).toBe(404);
      expect(read.json().error.key).toBe("translation.entity_not_found");

      const write = await app.inject({
        method: "PUT",
        url: "/admin/i18n/translatable/setting/instance_display_name",
        headers: { cookie },
        payload: { locale: "fa", values: { label: "rewritten" } },
      });
      expect(write.statusCode).toBe(404);
      await expectRowCount("translation", { entityType: "setting" }, 0);

      // The setting the operator may see is still theirs to translate.
      const open = await app.inject({
        method: "GET",
        url: "/admin/i18n/translatable/setting/site_title",
        headers: { cookie },
      });
      expect(open.statusCode).toBe(200);
    });

    it("🔴 coverage counts only the settings the operator may see", async () => {
      await settings();
      const { cookie } = await asAdmin(app, ["settings:manage"]);

      const res = await app.inject({
        method: "GET",
        url: "/admin/i18n/coverage?entityType=setting&locale=fa",
        headers: { cookie },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().total).toBe(1);
      expect(JSON.stringify(res.json())).not.toContain("instance_display_name");
    });

    it("the group's capability opens it", async () => {
      await settings();
      const { cookie } = await asAdmin(app, ["settings:manage", "instance:manage"]);
      const read = await app.inject({
        method: "GET",
        url: "/admin/i18n/translatable/setting/instance_display_name",
        headers: { cookie },
      });
      expect(read.statusCode).toBe(200);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("PUT /admin/i18n/translatable/{entityType}/{id} — a row every organisation shares (F-041)", () => {
    // `PUT /admin/taxonomies/{id}/terms/{termId}/translations/{locale}` refuses
    // a tenant; this door wrote the same translation rows with no such check.
    async function tenant(scope: "" | "@all_orgs" = "") {
      const key = `org${Math.random().toString(36).slice(2, 8)}`;
      const organization = await prisma.organization.create({ data: { key, name: "Tenant" } });
      return asOperatorIn(app, organization, [`taxonomy:manage${scope}` as "taxonomy:manage"]);
    }
    const put = (headers: Record<string, string>, id: string) =>
      app.inject({
        method: "PUT",
        url: `/admin/i18n/translatable/term/${id}`,
        headers,
        payload: { locale: "fa", values: { name: "کفش" } },
      });

    it("🔴 refuses a tenant's operator with 403, and writes nothing", async () => {
      const term = await makeTerm("Shoes", "shoes");
      const operator = await tenant();

      const res = await put(operator.headers, term.id);

      expect(res.statusCode).toBe(403);
      expect(res.json().error.key).toBe("translation.rows_are_the_instances");
      await expectRowCount("translation", { entityType: "term" }, 0);
    });

    it("lets the permission held with `:all_orgs` translate it", async () => {
      const term = await makeTerm("Shoes", "shoes");
      const supervisor = await tenant("@all_orgs");
      const res = await put(supervisor.headers, term.id);
      expect(res.statusCode, res.body.slice(0, 240)).toBe(200);
    });
  });
});
