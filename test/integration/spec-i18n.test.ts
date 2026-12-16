import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { jsonOf } from "../helpers/http.js";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M28 T28.7 — mapping i18n for spec templates. The single sheet and the compare
 * matrix localize group names, key labels/units, and SELECT option labels for
 * the requested locale (fallback default→base, never blank). A SELECT value
 * renders as its localized option label while the stored value stays canonical
 * (diff joins on the raw value). Admin translate endpoints round-trip and
 * enforce option-value parity. Localization adds O(1) batched translation loads
 * per entity type (no N+1).
 *
 * Entries here are created directly in `fa` (the spec sheet is locale-scoped to
 * the entry per D2, so a fa read needs a fa row); the request budget is kept
 * modest so the in-memory rate limiter (100/min, per test-file app) isn't hit.
 */

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

// In-memory Redis stand-in (spec + translation caches use get/set/del/mget/scan).
const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

interface FormIds {
  form: { id: string };
  main: { id: string };
  ram: { id: string };
  condition: { id: string };
}

describe("spec mapping i18n (M28 T28.7)", () => {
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
    fakeRedis.store.clear();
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

  /** The public spec sheet, as this file asserts on it. */
  interface SpecSheet {
    groups: {
      name?: string;
      keys: { key: string; label?: string; unit?: string | null; value?: unknown }[];
    }[];
  }

  /** A "phone-specs" form: group Main → ram NUMBER/GB + condition SELECT[new,used]. */
  async function setupForm(): Promise<FormIds> {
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
    const condition = (
      await post(`/admin/spec-forms/${form.id}/groups/${main.id}/keys`, {
        key: "condition",
        label: "Condition",
        type: "SELECT",
        options: ["new", "used"],
      })
    ).json().key;
    return { form, main, ram, condition };
  }

  /** The form + a "phone" type wired to it, plus published fa entries with values. */
  async function scaffold(entries: { slug: string; ram: number; condition: string }[]) {
    const ids = await setupForm();
    const type = (
      await post("/admin/content-types", {
        key: "phone",
        name: "Phone",
        kind: "COLLECTION",
        isRoutable: true,
      })
    ).json().contentType;
    await patch(`/admin/content-types/${type.id}`, { config: { specFormKey: "phone-specs" } });

    for (const e of entries) {
      const entry = (
        await post("/admin/entries", {
          contentTypeId: type.id,
          title: e.slug.toUpperCase(),
          slug: e.slug,
          data: {},
          locale: "fa",
        })
      ).json().entry;
      await put(`/admin/entries/${entry.id}/specs`, {
        values: { [ids.ram.id]: e.ram, [ids.condition.id]: e.condition },
      });
      await post(`/admin/entries/${entry.id}/publish`, {});
    }
    return ids;
  }

  /** Translate the whole form into fa (group name, key label/unit, option labels). */
  async function translateFa(ids: FormIds) {
    await put(`/admin/spec-forms/${ids.form.id}/groups/${ids.main.id}/translations/fa`, {
      name: "اصلی",
    });
    await put(
      `/admin/spec-forms/${ids.form.id}/groups/${ids.main.id}/keys/${ids.ram.id}/translations/fa`,
      { label: "حافظه", unit: "گیگابایت" },
    );
    await put(
      `/admin/spec-forms/${ids.form.id}/groups/${ids.main.id}/keys/${ids.condition.id}/translations/fa`,
      { label: "وضعیت", options: { new: "نو", used: "کارکرده" } },
    );
  }

  const keyOf = <T extends { key: string }>(
    sheet: { groups: { keys: T[] }[] },
    key: string,
  ): T | undefined => sheet.groups[0]?.keys.find((k) => k.key === key);

  it("localizes a key's label + unit for the locale, falls back to base otherwise (AC1/AC5)", async () => {
    const ids = await scaffold([{ slug: "x100", ram: 8, condition: "used" }]);

    // Before any translation the fa sheet falls back to the base strings
    // (default→base) — never blank (AC5).
    const before = (await pub("/content/phone/x100/specs?locale=fa")).json();
    expect(before.groups[0].name).toBe("Main");
    expect(keyOf(before, "ram")).toMatchObject({ label: "RAM", unit: "GB" });

    // After translating, the fa sheet shows the localized group/label/unit (AC1).
    await translateFa(ids);
    const fa = (await pub("/content/phone/x100/specs?locale=fa")).json();
    expect(fa.groups[0].name).toBe("اصلی");
    expect(keyOf(fa, "ram")).toMatchObject({ label: "حافظه", unit: "گیگابایت", value: 8 });
  });

  it("renders a SELECT value as its localized option label; stored value stays canonical (AC2)", async () => {
    const ids = await scaffold([{ slug: "x100", ram: 8, condition: "used" }]);
    await translateFa(ids);

    const fa = (await pub("/content/phone/x100/specs?locale=fa")).json();
    expect(keyOf(fa, "condition")).toMatchObject({ label: "وضعیت", value: "کارکرده" });

    // The persisted value is untouched — only the rendered cell is localized.
    const stored = await prisma.specValue.findFirst({ where: { specKeyId: ids.condition.id } });
    expect(stored?.value).toBe("used");
  });

  it("localizes the compare matrix in one batched load per entity type; diffs on raw values (AC2/AC3/perf)", async () => {
    const ids = await scaffold([
      { slug: "x100", ram: 8, condition: "used" },
      { slug: "x200", ram: 8, condition: "new" },
      { slug: "x300", ram: 8, condition: "used" },
    ]);
    await translateFa(ids);

    // Cold translation cache so the batched loads are actually counted.
    fakeRedis.store.clear();
    const realFindMany = prisma.translation.findMany.bind(prisma.translation);
    let translationLoads = 0;
    const loadedTypes: string[] = [];
    prisma.translation.findMany = ((args: unknown) => {
      translationLoads += 1;
      const where = (args as { where?: { entityType?: string } }).where;
      if (where?.entityType) loadedTypes.push(where.entityType);
      return realFindMany(args as never);
    }) as typeof prisma.translation.findMany;

    let body: {
      groups: {
        name: string;
        keys: {
          key: string;
          label: string;
          unit: string | null;
          values: unknown[];
          differs?: boolean;
        }[];
      }[];
    };
    try {
      body = (
        await pub("/content/phone/specs/compare?slugs=x100,x200,x300&diff=true&locale=fa")
      ).json();
    } finally {
      prisma.translation.findMany = realFindMany as typeof prisma.translation.findMany;
    }

    const rows = body.groups[0]?.keys ?? [];
    expect(body.groups[0]?.name).toBe("اصلی");
    const ramRow = rows.find((r) => r.key === "ram")!;
    expect(ramRow).toMatchObject({ label: "حافظه", unit: "گیگابایت" });
    const condRow = rows.find((r) => r.key === "condition")!;
    expect(condRow.label).toBe("وضعیت");
    // 3 columns; option values render as fa labels.
    expect(condRow.values).toEqual(["کارکرده", "نو", "کارکرده"]);
    // Diff is computed on the RAW canonical values, not the localized labels.
    expect(ramRow.differs).toBe(false); // 8, 8, 8 → all equal
    expect(condRow.differs).toBe(true); // used, new, used → differ

    // Exactly one batched load per translatable entity type — never per-cell
    // across the 3×2 matrix, which is what this scenario exists to catch: a
    // per-cell read would be 6 or more, and the number below would move with
    // the fixture rather than with the design.
    //
    // Named as a LIST rather than a literal, because the literal is what goes
    // stale: #886 added `specForm` as a third translatable type on this path
    // and a bare `toBe(2)` read as a regression when it was a correct
    // consequence. The next type added here should move this list, and the
    // failure should say which one is missing.
    const BATCHED_TYPES = ["specForm", "specGroup", "specKey"];
    expect(translationLoads, `one batched load per ${BATCHED_TYPES.join(", ")}`).toBe(
      BATCHED_TYPES.length,
    );
    // 🔴 And the count is one PER TYPE, not three of anything. A bare count
    // cannot tell "one each" from "two of one and none of another", which is
    // the failure a count is usually trusted to catch. Measured: each type is
    // asked for exactly once, with every id of that type in a single `in`.
    expect([...loadedTypes].sort()).toEqual(BATCHED_TYPES);
  });

  it("rejects an option label whose value isn't one of the key's options (AC4/parity)", async () => {
    const ids = await setupForm();
    const res = await put(
      `/admin/spec-forms/${ids.form.id}/groups/${ids.main.id}/keys/${ids.condition.id}/translations/fa`,
      { options: { refurbished: "بازسازی‌شده" } },
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBeTruthy();
  });

  it("rejects a translation into a disabled locale (422)", async () => {
    const ids = await setupForm();
    const res = await put(
      `/admin/spec-forms/${ids.form.id}/groups/${ids.main.id}/keys/${ids.ram.id}/translations/de`,
      { label: "Arbeitsspeicher" },
    );
    expect(res.statusCode).toBe(422);
  });

  it("leaves a newly added (untranslated) option falling back to its value, never blank", async () => {
    const ids = await scaffold([{ slug: "x100", ram: 8, condition: "used" }]);
    await translateFa(ids);

    // Grow the option set AFTER translating; the new value has no fa label.
    await patch(`/admin/spec-forms/${ids.form.id}/groups/${ids.main.id}/keys/${ids.condition.id}`, {
      options: ["new", "used", "refurbished"],
    });
    const entry = await prisma.entry.findFirst({ where: { slug: "x100", locale: "fa" } });
    await put(`/admin/entries/${entry!.id}/specs`, {
      values: { [ids.ram.id]: 8, [ids.condition.id]: "refurbished" },
    });
    await post(`/admin/entries/${entry!.id}/publish`, {});

    const fa = jsonOf<SpecSheet>(await pub("/content/phone/x100/specs?locale=fa"));
    expect(keyOf(fa, "condition")?.value).toBe("refurbished"); // the value, not blank
  });
});
