import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";
import { composeUnits } from "../../src/modules/composition.js";
import { defineModule } from "../../src/modules/define.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { selectModules } from "../../src/modules/selection.js";
import {
  defineTranslatable,
  type TranslatableDefinition,
} from "../../src/services/i18n/translatable-define.js";
import { asDeveloper } from "../helpers/actors.js";
import { resetDatabase } from "../helpers/db.js";

/**
 * The kernel's `translatables` slot (M76 T76.2, #1318): each unit contributes
 * the types whose copy its tables hold, and the kernel's human translation
 * surface — the generic write, `/admin/i18n/translatable`, its coverage
 * report — reads the composed ones. The kernel lists none of the modules'.
 *
 * The sample module fills the slot from outside the core, and the surface opens
 * its type: `test/contract/extension-slots.test.ts`.
 */

const composed = (composition = firstPartyComposition()) =>
  composition.slot<TranslatableDefinition>("translatables");

/**
 * The table the kernel kept until #1318 (`TRANSLATABLE` and `ENTITY_SOURCES`),
 * written out: every type, its fields with their limits, and the capability
 * its surface is gated on. The move changed who declares each, and nothing of
 * what is declared.
 */
const BEFORE: Record<
  string,
  { fields: TranslatableDefinition["fields"]; capability: string | null }
> = {
  profileField: {
    fields: [
      { field: "label", maxLength: 200 },
      { field: "helpText" },
      { field: "options", kind: "json-labels" },
    ],
    capability: "settings:manage",
  },
  setting: {
    fields: [
      { field: "label", maxLength: 200 },
      { field: "options", kind: "json-labels" },
    ],
    capability: "settings:manage",
  },
  division: { fields: [{ field: "name", maxLength: 200 }], capability: null },
  uploadPolicy: {
    fields: [{ field: "name", maxLength: 200 }, { field: "description" }],
    capability: null,
  },
  label: { fields: [{ field: "name", maxLength: 200 }], capability: null },
  contentField: {
    fields: [
      { field: "label", maxLength: 200 },
      { field: "helpText" },
      { field: "itemLabels", kind: "json-labels" },
    ],
    capability: "content:manage",
  },
  contentType: { fields: [{ field: "name", maxLength: 200 }], capability: "content:manage" },
  taxonomy: {
    fields: [{ field: "name", maxLength: 200 }, { field: "description" }],
    capability: "taxonomy:manage",
  },
  term: {
    fields: [{ field: "name", maxLength: 200 }, { field: "description" }],
    capability: "taxonomy:manage",
  },
  specForm: {
    fields: [{ field: "name", maxLength: 200 }, { field: "description" }],
    capability: "specs:manage",
  },
  specGroup: {
    fields: [{ field: "name", maxLength: 200 }, { field: "description" }],
    capability: "specs:manage",
  },
  specKey: {
    fields: [
      { field: "label", maxLength: 200 },
      { field: "unit", maxLength: 64 },
      { field: "options", kind: "json-labels" },
    ],
    capability: "specs:manage",
  },
  // Not in `TRANSLATABLE`: the controller special-cased it, read-only.
  entry: { fields: [], capability: "content:manage" },
  coupon: { fields: [{ field: "description" }], capability: "coupons:manage" },
  shippingMethod: {
    fields: [{ field: "title", maxLength: 200 }, { field: "description" }],
    capability: "shipping:manage",
  },
  currency: {
    fields: [
      { field: "name", maxLength: 100 },
      { field: "symbol", maxLength: 8 },
    ],
    capability: "settings:manage",
  },
  // M81 T81.9: the wallet's first, on the grant that carries the products' own permissions.
  walletTopUpProduct: {
    fields: [{ field: "title", maxLength: 200 }, { field: "description" }],
    capability: "settings:manage",
  },
  orderState: { fields: [{ field: "name", maxLength: 200 }], capability: "orders:manage" },
  campaign: { fields: [{ field: "badgeLabel", maxLength: 60 }], capability: "coupons:manage" },
  formField: {
    fields: [
      { field: "label", maxLength: 200 },
      { field: "helpText" },
      { field: "options", kind: "json-labels" },
    ],
    capability: "forms:manage",
  },
  form: {
    fields: [
      { field: "title", maxLength: 200 },
      { field: "description" },
      { field: "ackSubject", maxLength: 200 },
      { field: "ackHeadline", maxLength: 200 },
      { field: "ackBody" },
    ],
    capability: "forms:manage",
  },
};

describe("the first-party types, each from the unit that owns its table", () => {
  it("composes every type once, with its owner", () => {
    expect(composed().owned.map(({ owner, entry }) => `${owner}:${entry.type}`)).toEqual([
      "kernel:profileField",
      "kernel:setting",
      "kernel:division",
      "kernel:uploadPolicy",
      "kernel:label",
      "content:contentField",
      "content:contentType",
      "content:taxonomy",
      "content:term",
      "content:specForm",
      "content:specGroup",
      "content:specKey",
      "content:entry",
      // M81 T81.9: a top-up product's name and description.
      "wallet:walletTopUpProduct",
      "commerce:coupon",
      "commerce:shippingMethod",
      "commerce:currency",
      "commerce:orderState",
      "commerce:campaign",
      "engagement:formField",
      "engagement:form",
    ]);
  });

  it("declares what the kernel's table declared, field for field and guard for guard", () => {
    const now = Object.fromEntries(
      composed().entries.map((entry) => [
        entry.type,
        { fields: entry.fields, capability: entry.surface?.capability ?? null },
      ]),
    );
    expect(now).toEqual(BEFORE);
  });

  it("leaves a disabled module's types out", () => {
    const content = selectModules(["content"]);
    const types = composed(composeUnits(content.units, content.known)).entries.map((e) => e.type);
    expect(types).toContain("setting");
    expect(types).toContain("term");
    for (const type of ["coupon", "currency", "form", "formField"]) {
      expect(types, type).not.toContain(type);
    }
  });
});

describe("a type is refused where it is defined, and where it is composed", () => {
  const surface = {
    kind: "fields" as const,
    capability: "settings:manage" as const,
    loadOne: async () => null,
    loadAll: async () => [],
    idOf: () => "x",
  };

  it("refuses a value → label field whose surface cannot say what the labels are", () => {
    expect(() =>
      defineTranslatable({
        type: "probeThing",
        fields: [{ field: "options", kind: "json-labels" }],
        surface,
      }),
    ).toThrow(/"options" is a value → label map/);
  });

  it("refuses a type with nothing to translate, and rows that declare fields", () => {
    expect(() => defineTranslatable({ type: "probeThing", fields: [], surface })).toThrow(
      /declares no field, and is not translated as rows/,
    );
    expect(() =>
      defineTranslatable({
        type: "probeThing",
        fields: [{ field: "name" }],
        surface: {
          kind: "rows",
          capability: "settings:manage",
          permission: "settings.view",
          read: async () => ({ groupId: "g", entries: [], missingLocales: [] }),
        },
      }),
    ).toThrow(/translated as rows, and declares fields/);
    expect(() => defineTranslatable({ type: "Probe thing", fields: [{ field: "name" }] })).toThrow(
      /camelCase/,
    );
  });

  const probe = (id: string, translatables: TranslatableDefinition[]) =>
    defineModule({
      id,
      label: id,
      description: `The ${id} probe.`,
      contributes: { translatables },
    });

  it("refuses a surface gated on a capability no unit composed here declares", () => {
    const ghost = probe("probe_ghost", [
      {
        type: "ghostThing",
        fields: [{ field: "name" }],
        surface: { ...surface, capability: "ghost:haunt" as never },
      },
    ]);
    expect(() => composeUnits(selectModules(["content", ghost]).units)).toThrow(
      /"probe_ghost" contributes "ghostThing" to translatables, which its registry refuses: its surface is gated on "ghost:haunt"/,
    );
  });

  it("refuses a type a second unit contributes, naming both", () => {
    const twice = probe("probe_twice", [{ type: "term", fields: [{ field: "name" }] }]);
    expect(() => composeUnits(selectModules(["content", twice]).units)).toThrow(
      '"term" is contributed to translatables twice: by "content" and by "probe_twice".',
    );
  });
});

describe("the surface answers a type whose module is off as a type nobody declared", () => {
  let all: FastifyInstance;
  let contentOnly: FastifyInstance;

  beforeAll(async () => {
    all = await buildApp();
    contentOnly = await buildApp({ modules: ["content"] });
    await Promise.all([all.ready(), contentOnly.ready()]);
  }, 60_000);
  afterAll(async () => {
    await all?.close();
    await contentOnly?.close();
    await resetDatabase();
  });
  beforeEach(async () => resetDatabase());

  // In English, so a refusal is told from a missing row by what it says.
  const get = async (app: FastifyInstance, url: string) =>
    app.inject({
      method: "GET",
      url,
      headers: { cookie: (await asDeveloper(app)).cookie, "accept-language": "en" },
    });

  it("404s commerce's coupon without commerce, and finds the type with it", async () => {
    const off = await get(contentOnly, "/admin/i18n/translatable/coupon/no-such-coupon");
    expect(off.statusCode).toBe(404);
    expect(off.json().error.message).toBe('"coupon" is not a translatable entity type.');
    const coverage = await get(contentOnly, "/admin/i18n/coverage?entityType=coupon&locale=en");
    expect(coverage.statusCode).toBe(404);
    expect(coverage.json().error.message).toBe('"coupon" is not a translatable entity type.');

    // With commerce the type is found, and it is the ROW that is missing.
    const on = await get(all, "/admin/i18n/translatable/coupon/no-such-coupon");
    expect(on.statusCode).toBe(404);
    expect(on.json().error.message).toBe("The entity to translate was not found.");
  });

  it("keeps the kernel's types and content's where content runs", async () => {
    for (const type of ["setting", "contentType"]) {
      const res = await get(contentOnly, `/admin/i18n/translatable/${type}/no-such-row`);
      expect(res.json().error.message, type).toBe("The entity to translate was not found.");
    }
  });

  it("refuses to write content's entry, translated as rows, and reports no coverage for it", async () => {
    // The surface's `entry` is content's row surface now (it was a branch in
    // the kernel's controller). Its READ answers 500 and is #1328, as it did
    // before the move; the write's refusal and the coverage report are held.
    const put = await all.inject({
      method: "PUT",
      url: "/admin/i18n/translatable/entry/any-entry",
      headers: { cookie: (await asDeveloper(all)).cookie, "accept-language": "en" },
      payload: { locale: "fa", values: { title: "x" } },
    });
    expect(put.statusCode).toBe(422);
    expect(put.json().error.details.fields).toEqual({
      entityType: '"entry" is not a translatable entity type.',
    });
    const coverage = await get(all, "/admin/i18n/coverage?entityType=entry&locale=en");
    expect(coverage.statusCode).toBe(404);
  });
});
