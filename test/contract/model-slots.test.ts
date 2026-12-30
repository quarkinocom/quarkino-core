import { describe, expect, it } from "vitest";
import { NO, global_, purgeable, retained, scoped } from "../../src/data/models/classify.js";
import {
  defineModel,
  type ModelDeclaration,
  type OwnedModel,
} from "../../src/data/models/define.js";
import { FIRST_PARTY_MODELS } from "../helpers/first-party-models.js";
import { governed, moduleOwnerOf, registryGaps } from "../../src/data/models/govern.js";
import { SLOT_CATALOGUE } from "../../src/modules/contributions.js";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { composeSelection } from "../../src/modules/locales-unit.js";
import { defineModule } from "../../src/modules/define.js";
import { FIRST_PARTY_MODULES } from "../../src/modules/index.js";
import { KERNEL } from "../../src/modules/kernel/module.js";
import { selectModules } from "../../src/modules/selection.js";
import {
  KERNEL_TABLE_SCOPE,
  tableScope,
  modelOwner,
  modelsInSchema,
  scopingColumns,
} from "../../src/services/authz/scoped-tables.js";
import { HistoryTargetType } from "../../src/services/history/constants.js";
import { trackedModels } from "../../src/services/history/registry.js";
import { sectionOf } from "../../src/services/privacy/export-sections.js";
import { KERNEL_PERSONAL_DATA, personalData } from "../../src/services/privacy/personal-data.js";
import { KERNEL_RETENTION_POLICY, retentionPolicy } from "../../src/services/retention/policy.js";
import { purgeJobs } from "../../src/services/retention/registry.js";
import { SAMPLE_ROW_FACTORIES } from "../fixtures/modules/sample/leakage.js";
import { SAMPLE_MODELS, SAMPLE_PROBE } from "../fixtures/modules/sample/models.js";
import { sampleModule } from "../fixtures/modules/sample/module.js";
import { FIRST_PARTY_ROW_FACTORIES } from "../helpers/leakage/index.js";
import { factoryGaps, type ScopedModel } from "../helpers/leakage/kit.js";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { SCHEMA_DIR, withoutIgnored } from "../../src/data/models/schema-source.js";
import { Prisma } from "../../src/generated/prisma/client.js";
import { composeFirstParty } from "../helpers/composition.js";
import { MODULE_DEPENDS_ON } from "../../scripts/deps/owners.js";
import { modelOwners } from "../../scripts/deps/tables.js";
import { customersExport } from "../../src/services/export/definitions/customers.export.js";
import { CONTENT_SLOTS } from "../../src/modules/content/slots.js";
import { FIRST_PARTY_UNITS, REGISTERED_UNITS } from "../../src/modules/first-party-units.js";
import { PROJECT_MODULES } from "../../src/projects/index.js";
import { modelsDeclaredBy } from "../../src/data/models/known.js";
import { assistActions } from "../../src/services/assist/actions.js";
import { entriesExport } from "../../src/services/export/definitions/entries.export.js";
import { redirectsImport } from "../../src/services/import/definitions/redirects.import.js";
import { peopleReports } from "../../src/services/reports/definitions/people.reports.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A module's tables, classified where it declares them (M72 T72.7).
 *
 * Every registry that governs data (who owns a row, whether it is about a
 * person, when it may be deleted, its export section, its purge job, its
 * history) keeps the kernel's own models in its file and reads the
 * declarations of every unit the process knows, whether or not it runs it
 * (M76 D76.4): a module that is off still has its tables, and a module from
 * outside the core is governed as a first-party one is. The fixture module
 * (`sample`) is held to the same rules against the schema's model list with its
 * one model added. It has no table of its own: its model is a declaration in
 * the fixture, and the schema folder (M73 T73.2) holds only what ships, so
 * composing it with its model is refused.
 */

const SCHEMA = SCHEMA_DIR;
const REQUIRED = [
  ["scoped-tables", KERNEL_TABLE_SCOPE, (d: ModelDeclaration) => d.scope],
  ["personal-data", KERNEL_PERSONAL_DATA, (d: ModelDeclaration) => d.personalData],
  ["retention", KERNEL_RETENTION_POLICY, (d: ModelDeclaration) => d.retention],
] as const;

/**
 * Every registered unit and the models each declares: the core's, then a
 * project's (#1380). The guards below hold a project's tables as they hold the
 * core's; in the core the two lists are the first-party ones.
 */
const UNITS = REGISTERED_UNITS.map((unit) => unit.id);
const KNOWN_MODELS: readonly OwnedModel[] = [
  ...FIRST_PARTY_MODELS,
  ...modelsDeclaredBy(PROJECT_MODULES),
];

/** The schema's model list and the first-party declarations, with the sample's model added. */
const withSample = (declaration: ModelDeclaration = SAMPLE_PROBE) => ({
  schema: [...modelsInSchema(SCHEMA), "SampleProbe"],
  owned: [...KNOWN_MODELS, { owner: "sample", declaration }] as OwnedModel[],
});

/** The sample, contributing its model: one the schema does not have, so it is refused where composed. */
const sampleWithModels = (models: readonly ModelDeclaration[] = SAMPLE_MODELS) =>
  defineModule({ ...sampleModule, contributes: { ...sampleModule.contributes, models } });

const scopedOf = (owned: readonly OwnedModel[]): ScopedModel[] =>
  owned
    .filter(({ declaration: { scope } }) => scope.scope === "organization" && scope.via === null)
    .map(({ owner, declaration }) => ({ model: declaration.model, owner }));

describe("every model is classified once, and its owner is recorded (AC1)", () => {
  it.each(REQUIRED)(
    "%s classifies every model in the schema exactly once",
    (name, kernel, pick) => {
      const gaps = registryGaps(name, modelsInSchema(SCHEMA), kernel, pick);
      expect(gaps, gaps.join("\n")).toEqual([]);
    },
  );

  it("records an owner for every model, and only the units that exist", () => {
    const owners = modelsInSchema(SCHEMA).map((model) => [model, modelOwner(model)] as const);
    expect(owners.filter(([, owner]) => owner === undefined)).toEqual([]);
    // Every owner is a registered unit, and the kernel and every first-party
    // module own tables; a project's module may own none.
    const owning = new Set(owners.map(([, owner]) => owner));
    expect([...owning].filter((owner) => !UNITS.includes(owner!))).toEqual([]);
    for (const id of FIRST_PARTY_UNITS.map((unit) => unit.id))
      expect(owning.has(id), id).toBe(true);
    // A module's models are exactly its declarations; the kernel's are the rest.
    for (const module of FIRST_PARTY_MODULES) {
      expect(owners.filter(([, owner]) => owner === module.id).map(([model]) => model)).toEqual(
        expect.arrayContaining((module.contributes.models ?? []).map((d) => d.model)),
      );
    }
    expect(owners.filter(([, owner]) => owner === "kernel").map(([model]) => model)).toEqual(
      modelsInSchema(SCHEMA).filter((model) => model in KERNEL_TABLE_SCOPE),
    );
  });

  // The nine files a new model owed were decisions nothing asked for. A
  // declaration asks for all of them, and each registry's module entries are
  // the declaration's own objects, not copies that could drift from it.
  it("reads each registry's module entries from the declarations themselves", () => {
    const moduleJobs = purgeJobs().filter((job) => moduleOwnerOf(job.model) !== undefined);
    expect(moduleJobs.length).toBeGreaterThan(0);
    for (const { declaration: d } of FIRST_PARTY_MODELS) {
      expect(tableScope()[d.model], d.model).toBe(d.scope);
      expect(personalData()[d.model], d.model).toBe(d.personalData);
      expect(retentionPolicy()[d.model], d.model).toBe(d.retention);
      expect(sectionOf()[d.model], d.model).toBe(d.exportSection);
      expect(
        purgeJobs().find((job) => job.model === d.model),
        d.model,
      ).toBe(d.purge);
      if (d.history) {
        const { type, ...definition } = d.history;
        expect(trackedModels()[type], d.model).toEqual(definition);
      }
    }
    expect(moduleJobs).toEqual(FIRST_PARTY_MODELS.flatMap(({ declaration: d }) => d.purge ?? []));
  });

  it("runs the kernel's purge jobs first, then the modules'", () => {
    const firstModule = purgeJobs().findIndex((job) => moduleOwnerOf(job.model) !== undefined);
    expect(
      purgeJobs()
        .slice(firstModule)
        .every((job) => moduleOwnerOf(job.model) !== undefined),
    ).toBe(true);
  });

  it("tracks exactly the history vocabulary, a module's types included", () => {
    expect(Object.keys(trackedModels()).sort()).toEqual(Object.values(HistoryTargetType).sort());
    expect(
      FIRST_PARTY_MODELS.flatMap(({ declaration: d }) =>
        d.history ? [d.history.type] : [],
      ).sort(),
    ).toEqual(["claim_item", "entry", "order", "subscription"]);
  });

  it("opens the models slot, and every manifest contributes the list the registries read", () => {
    expect(SLOT_CATALOGUE.find((slot) => slot.slot === "models")).toMatchObject({
      status: "open",
      contractTest: "test/contract/model-slots.test.ts",
    });
    expect(() => composeUnits(selectModules("all").units)).not.toThrow();
    // The kernel's models stay in the registries' files.
    expect(KERNEL.contributes.models ?? []).toEqual([]);
    for (const module of FIRST_PARTY_MODULES) {
      expect(module.contributes.models, module.id).toEqual(
        FIRST_PARTY_MODELS.filter(({ owner }) => owner === module.id).map((o) => o.declaration),
      );
    }
  });

  it("composes the enabled units' models, and only theirs", () => {
    const all = composeUnits(selectModules("all").units);
    expect(all.slot("models").entries).toHaveLength(KNOWN_MODELS.length);
    const owners = new Set(all.slot("models").owned.map((entry) => entry.owner));
    expect(owners).toEqual(new Set(KNOWN_MODELS.map((entry) => entry.owner)));
    for (const id of FIRST_PARTY_MODULES.map((module) => module.id))
      expect(owners.has(id)).toBe(true);
    const noShop = composeUnits(selectModules(["content", "engagement"]).units);
    expect(noShop.slot("models").owned.some((entry) => entry.owner === "commerce")).toBe(false);
  });
});

describe("a module that is off is still governed (AC2)", () => {
  // Composition decides what is SERVED. The registries are what governs a
  // table, and they are the same with commerce off: a guard reading only the
  // enabled units would pass by construction for exactly the module that is
  // off, which is the guard green for the wrong reason AC2 exists to forbid.
  // They read the units the process KNOWS, which an entry point composes
  // beside the ones it runs (M76 D76.4).
  const noShop = composeSelection(selectModules(["content", "engagement"]), undefined);
  const commerce = FIRST_PARTY_MODELS.filter(({ owner }) => owner === "commerce");

  it("classifies, exports, sweeps and tracks commerce's tables with commerce off", () => {
    runInComposition(noShop, () => {
      for (const { declaration: d } of commerce) {
        expect(tableScope()[d.model], d.model).toBe(d.scope);
        expect(personalData()[d.model], d.model).toBe(d.personalData);
        expect(retentionPolicy()[d.model], d.model).toBe(d.retention);
        expect(sectionOf()[d.model], d.model).toBe(d.exportSection);
      }
      expect(purgeJobs().map((job) => job.key)).toEqual(
        expect.arrayContaining(["payment_links", "stock_waitlist_entries", "webhook_events"]),
      );
      expect(trackedModels().order.model).toBe("Order");
    });
  });

  it("puts commerce's scoped tables in the leakage matrix with commerce off", () => {
    const scoped = scopedOf(commerce).map(({ model }) => model);
    expect(scoped.length).toBeGreaterThan(0);
    runInComposition(noShop, () => {
      expect(scopingColumns()).toEqual(expect.arrayContaining(scoped));
    });
    expect(Object.keys(FIRST_PARTY_ROW_FACTORIES.commerce!).sort()).toEqual(scoped.sort());
  });
});

describe("the fixture module's model is held to the same guard (AC3)", () => {
  it("closes every gap once it is declared", () => {
    const { schema, owned } = withSample();
    for (const [name, kernel, pick] of REQUIRED) {
      expect(registryGaps(name, schema, kernel, pick, owned), name).toEqual([]);
    }
  });

  it("names the model and its owner when the scope is removed", () => {
    const { scope: _scope, ...unscoped } = SAMPLE_PROBE;
    const { schema, owned } = withSample(unscoped as ModelDeclaration);
    expect(
      registryGaps("scoped-tables", schema, KERNEL_TABLE_SCOPE, (d) => d.scope, owned),
    ).toEqual(['"SampleProbe", owned by "sample", is not classified in scoped-tables.']);
    // And at boot, before anything else is asked of it.
    expect(() => composeUnits([KERNEL, sampleWithModels([unscoped as ModelDeclaration])])).toThrow(
      /"sample" contributes "SampleProbe" to models.*declares no scope/s,
    );
  });

  it("names a model in the schema that nobody declares", () => {
    const { schema } = withSample();
    expect(registryGaps("retention", schema, KERNEL_RETENTION_POLICY, (d) => d.retention)).toEqual([
      '"SampleProbe" is in the schema and nobody classifies it in retention.',
    ]);
  });

  it("names a declaration whose model the schema does not have", () => {
    const { owned } = withSample();
    const gaps = registryGaps(
      "scoped-tables",
      modelsInSchema(SCHEMA),
      KERNEL_TABLE_SCOPE,
      (d) => d.scope,
      owned,
    );
    expect(gaps).toEqual([
      '"SampleProbe", owned by "sample", is classified in scoped-tables and is not in the schema.',
    ]);
  });

  it("names both owners of a model classified twice, and refuses the union", () => {
    const order = { ...SAMPLE_PROBE, model: "Order" };
    const { schema, owned } = withSample(order);
    expect(
      registryGaps("personal-data", schema, KERNEL_PERSONAL_DATA, (d) => d.personalData, owned),
    ).toEqual(
      expect.arrayContaining([
        '"Order" is classified in personal-data by "commerce" and by "sample".',
      ]),
    );
    expect(() =>
      governed("personal-data", KERNEL_PERSONAL_DATA, owned, (d) => d.personalData),
    ).toThrow('"Order" is classified in personal-data by "commerce" and by "sample"');
    // The kernel's own model, claimed by a module.
    expect(() =>
      governed(
        "scoped-tables",
        KERNEL_TABLE_SCOPE,
        [{ owner: "sample", declaration: { ...SAMPLE_PROBE, model: "User" } }],
        (d) => d.scope,
      ),
    ).toThrow('"User" is classified in scoped-tables by "kernel" and by "sample"');
  });

  it("governs a model a unit from outside the core declares, as the one that declares it (M76 D76.4)", () => {
    // The registries read the models of the units the composition knows, not
    // a list in the core, so a project module's table is scoped, exported,
    // kept and swept as a first-party one is. The sample stands in for such a
    // module: it declares Order, a table the schema has, in a process that
    // does not know commerce at all, and Order is then the sample's.
    const [order] = FIRST_PARTY_MODELS.filter(({ declaration }) => declaration.model === "Order");
    const withoutCommerce = selectModules(["content", "engagement"]).units;
    const owner = defineModule({
      id: "sample",
      label: "Sample",
      description: "Declares a table the core has, as a project module would its own.",
      contributes: { models: [order!.declaration] },
    });
    const composition = composeUnits([...withoutCommerce, owner]);
    const owned = composition.slot<ModelDeclaration>("models").owned;
    expect(owned.find((entry) => entry.entry.model === "Order")?.owner).toBe("sample");
    runInComposition(composition, () => {
      expect(tableScope().Order).toEqual(order!.declaration.scope);
      expect(modelOwner("Order")).toBe("sample");
    });
  });

  it("refuses a model the schema does not have, and one two units classify (fail closed)", () => {
    // A table first: the sample's probe has no migration, so it is refused at
    // composition rather than classified and never found.
    expect(() => composeUnits([KERNEL, sampleWithModels()])).toThrow(
      /"sample" contributes "SampleProbe" to models, which its registry refuses: it declares the model "SampleProbe", which the schema does not have/,
    );
    // Two owners of one table stop the boot, naming both: a module's...
    const [order] = FIRST_PARTY_MODELS.filter(({ declaration }) => declaration.model === "Order");
    const claiming = (declaration: ModelDeclaration) =>
      defineModule({
        id: "sample",
        label: "Sample",
        description: "Claims a table another unit owns.",
        contributes: { models: [declaration] },
      });
    expect(() =>
      composeUnits([...selectModules("all").units, claiming(order!.declaration)]),
    ).toThrow(/"Order" is contributed to models twice: by "commerce" and by "sample"/);
    // ...and the kernel's, which it classifies in its files rather than declares.
    expect(() => composeUnits([KERNEL, claiming({ ...SAMPLE_PROBE, model: "User" })])).toThrow(
      /models, as composed, is refused: "User" is classified in \S+ by "kernel" and by "sample"/,
    );
  });
});

describe("what reads the data registries is checked where the units are composed (M76 D76.4)", () => {
  // An exporter, a report, an importer and the assist boundary were checked
  // against the data registries as each definition loaded. With no list of the
  // modules' models, nothing is known then: the checks run in their slots, at
  // boot, against the models of every unit the process knows.
  const all = selectModules("all").units;
  const withSample = (contributes: Parameters<typeof defineModule>[0]["contributes"]) => [
    ...all,
    defineModule({ id: "sample", label: "Sample", description: "A contribution.", contributes }),
  ];

  it("refuses an exporter reading a model nobody classifies, naming the unit and the exporter", () => {
    const exporter = {
      ...entriesExport,
      key: "sample.things",
      columns: [
        ...entriesExport.columns,
        { key: "x", label: "X", type: "text" as const, source: { model: "Userz", column: "x" } },
      ],
    };
    expect(() => composeUnits(withSample({ exporters: [exporter] }))).toThrow(
      /"sample" contributes "sample\.things" to exporters, which its registry refuses: Export column names the model "Userz", which services\/privacy\/personal-data\.ts does not classify/,
    );
  });

  it("refuses a report whose personal column is not marked personal", () => {
    const [customerValue] = peopleReports;
    const report = {
      ...customerValue!,
      key: "sample.customer_value",
      columns: customerValue!.columns.map((column) =>
        column.key === "email" ? { ...column, personal: false } : column,
      ),
    };
    expect(() => composeUnits(withSample({ reports: [report] }))).toThrow(
      /"sample" contributes "sample\.customer_value" to reports, .*column "email" reads User\.email/,
    );
  });

  it("refuses an importer writing a tracked model the engine cannot read back by id", () => {
    const importer = { ...redirectsImport, key: "sample.settings", model: "Setting" };
    expect(() => composeUnits(withSample({ importers: [importer] }))).toThrow(
      /"sample" contributes "sample\.settings" to importers, .*carries a change history but has no `id`/,
    );
  });

  it("holds the assist boundary to the known models wherever an action is composed", () => {
    // The actions are content's slot (M76 D76.8), and read content's tables.
    // Its check holds them to every known model's classification: with known
    // units that classify no content table, the boundary fails closed.
    const [action] = assistActions;
    const assist = CONTENT_SLOTS.find((slot) => slot.slot === "assistActions")!;
    expect(() => assist.check!([action!], [], [KERNEL])).toThrow(
      /Assist input may read "Entry", which is not classified/,
    );
    expect(() => assist.check!([action!], [], FIRST_PARTY_UNITS)).not.toThrow();
    // Where no unit known declares the slot, an action is nobody's to hold.
    const alone = defineModule({
      id: "sample",
      label: "Sample",
      description: "An assist action without content.",
      contributes: { assistActions: [action!] },
    });
    expect(() => composeUnits([KERNEL, alone])).toThrow(
      /"sample" contributes to "assistActions", which no unit known here declares/,
    );
  });

  it("refuses an exporter's column on a model no unit known here declares", () => {
    // A module that reads engagement's newsletter rows without depending on
    // engagement. With engagement off its table is still there and still
    // classified: the known units govern it.
    const reader = defineModule({
      id: "sample",
      label: "Sample",
      description: "An exporter with a column on another module's table.",
      contributes: {
        exporters: [
          {
            ...customersExport,
            key: "sample.subscribers",
            columns: [
              ...customersExport.columns,
              {
                key: "subscribedVia",
                label: "Subscribed via",
                type: "text",
                source: { model: "NewsletterSubscriber", column: "source" },
              },
            ],
          },
        ],
      },
    });
    const selection = selectModules(["content", "commerce"]);
    expect(() => composeUnits([...FIRST_PARTY_UNITS, reader])).not.toThrow();
    // A process that does not know engagement at all has nobody to classify it.
    expect(() => composeUnits([...selection.units, reader])).toThrow(
      /"sample" contributes "sample\.subscribers" to exporters, .*"NewsletterSubscriber"/,
    );
  });

  it("composes commerce's customer export where engagement is unknown (#1310)", () => {
    // It read the newsletter's table itself until #1310, and a process that
    // knew commerce and not engagement refused it. The consent columns are now
    // asked of the consent record, which engagement fills when it is there.
    const selection = selectModules(["content", "commerce"]);
    expect(selection.units.map((unit) => unit.id)).not.toContain("engagement");
    expect(() => composeUnits(selection.units)).not.toThrow();
  });

  it("the boundary check reads each model's owner as the models slot has it (#1310)", () => {
    // `deps:check` takes a model's owner from the folder its `.prisma` file is
    // in, and a module's dependencies from a table of its own, so that it
    // loads no manifest. Both are held to what the units declare.
    const declared = new Map(
      FIRST_PARTY_MODELS.map(({ owner, declaration }) => [declaration.model, owner]),
    );
    const byFolder = modelOwners(SCHEMA_DIR);
    const modules = [...byFolder].filter(([, owner]) => owner !== "kernel");
    expect(Object.fromEntries(modules)).toEqual(Object.fromEntries(declared));
    expect(MODULE_DEPENDS_ON).toEqual(
      Object.fromEntries(FIRST_PARTY_MODULES.map((unit) => [unit.id, unit.dependsOn])),
    );
  });
});

describe("the leakage matrix names a scoped model it cannot build (AC4)", () => {
  const scoped = (): ScopedModel[] => [
    ...scopingColumns().map((model) => ({ model, owner: modelOwner(model)! })),
    ...scopedOf(withSample().owned.filter(({ owner }) => owner === "sample")),
  ];

  it("passes with the sample's kit", () => {
    expect(
      factoryGaps(scoped(), { ...FIRST_PARTY_ROW_FACTORIES, sample: SAMPLE_ROW_FACTORIES }),
    ).toEqual([]);
  });

  it("names the model and its owner without it", () => {
    expect(factoryGaps(scoped(), FIRST_PARTY_ROW_FACTORIES)).toEqual([
      "SampleProbe (sample) is organisation-scoped and the matrix cannot build one: add a " +
        "factory to sample's kit.",
    ]);
  });

  it("names a factory in the wrong unit's kit, and one for a model that is not scoped", () => {
    const misplaced = {
      ...FIRST_PARTY_ROW_FACTORIES,
      kernel: { ...FIRST_PARTY_ROW_FACTORIES.kernel, ...SAMPLE_ROW_FACTORIES },
    };
    expect(factoryGaps(scoped(), misplaced)).toEqual([
      "SampleProbe (sample) is organisation-scoped and its factory is in the kit of kernel, not " +
        "its owner's.",
    ]);
    const stale = { ...FIRST_PARTY_ROW_FACTORIES, sample: SAMPLE_ROW_FACTORIES };
    expect(
      factoryGaps(
        scopingColumns().map((model) => ({ model, owner: modelOwner(model)! })),
        stale,
      ),
    ).toEqual(["SampleProbe has a factory in sample's kit and is not organisation-scoped."]);
  });
});

describe("defineModel refuses a declaration whose parts disagree", () => {
  const base: ModelDeclaration = {
    model: "Probe",
    scope: scoped(),
    personalData: NO,
    retention: retained(),
  };
  const personal = {
    holds: "personal",
    fields: ["email"],
    export: "full",
    erase: "delete",
  } as unknown as ModelDeclaration["personalData"];
  const byAge = purgeable("a probe", { by: "age", days: 30, floorDays: 7 });
  const job = { key: "probes", model: "Probe", column: "createdAt", description: "Probes." };

  it("accepts a whole one, frozen", () => {
    const declared = defineModel(base);
    expect(declared).toEqual(base);
    expect(Object.isFrozen(declared)).toBe(true);
  });

  it.each([
    ["a model not named as the schema names it", { ...base, model: "probe" }, /PascalCase/],
    ["no scope", { ...base, scope: undefined }, /declares no scope/],
    ["no personal data", { ...base, personalData: undefined }, /declares no personalData/],
    ["no retention", { ...base, retention: undefined }, /declares no retention/],
    ["an instance scope without a reason", { ...base, scope: global_(" ") }, /does not say why/],
    ["an unknown scope", { ...base, scope: { scope: "tenant" } }, /has the scope "tenant"/],
    ["an export with no section", { ...base, personalData: personal }, /names no exportSection/],
    ["a section with no export", { ...base, exportSection: "probes" }, /exports nothing/],
    ["an age window with no job", { ...base, retention: byAge }, /declares no purge job/],
    ["a job on a retained table", { ...base, purge: job }, /is not purgeable by age/],
    [
      "a job for another model",
      { ...base, retention: byAge, purge: { ...job, model: "Other" } },
      /purge job for "Other"/,
    ],
    [
      "a history for another model",
      {
        ...base,
        history: { ...trackedModels().setting, type: HistoryTargetType.Setting },
      },
      /the history of "Setting"/,
    ],
  ])("refuses %s", (_label, declaration, message) => {
    expect(() => defineModel(declaration as ModelDeclaration)).toThrow(message);
  });
});

describe("the schema folder is what Prisma reads (M73 T73.2)", () => {
  // Every `.prisma` file under `prisma/`, whether the config reaches it or not:
  // a file Prisma silently ignores (prisma#28673) is exactly one it does not.
  const PRISMA_DIR = join(SCHEMA_DIR, "..");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return files(path);
      return name.endsWith(".prisma") ? [path] : [];
    });
  const modelsIn = (path: string) =>
    [...withoutIgnored(readFileSync(path, "utf8")).matchAll(/^model\s+(\w+)\s*\{/gm)].map(
      (m) => m[1]!,
    );
  const declared = files(PRISMA_DIR).flatMap(modelsIn).sort();
  const generated = Object.keys(Prisma.ModelName).sort();
  const registered = [
    ...new Set([
      ...Object.keys(tableScope()),
      ...Object.keys(personalData()),
      ...Object.keys(retentionPolicy()),
    ]),
  ].sort();

  const disagreement = (a: readonly string[], b: readonly string[]) => ({
    onlyFirst: a.filter((model) => !b.includes(model)),
    onlySecond: b.filter((model) => !a.includes(model)),
  });

  it("generates a client with every model a .prisma file under prisma/ declares, and no other", () => {
    expect(disagreement(declared, generated)).toEqual({ onlyFirst: [], onlySecond: [] });
  });

  it("classifies in the registries every model the client has, and no other", () => {
    expect(disagreement(generated, registered)).toEqual({ onlyFirst: [], onlySecond: [] });
  });

  it("keeps each model in its owner's folder, and the root file to the generator and datasource", () => {
    const misplaced = files(SCHEMA_DIR).flatMap((path) => {
      const [folder, ...rest] = relative(SCHEMA_DIR, path).split("/");
      if (rest.length === 0) return modelsIn(path).map((model) => `${model} in ${folder}`);
      return modelsIn(path)
        .filter((model) => modelOwner(model) !== folder)
        .map((model) => `${model} (${modelOwner(model)}) in ${folder}/${rest.join("/")}`);
    });
    expect(misplaced).toEqual([]);
  });
});
