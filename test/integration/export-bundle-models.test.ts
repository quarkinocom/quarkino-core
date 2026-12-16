import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * Every model the bundle claims to render really renders (#693).
 *
 * ## The green this replaces
 *
 * `export-bundle.test.ts` asked whether every **section** named in `sectionOf()`
 * exists in a built bundle. `sectionOf()` maps **69 models to 30 sections**, so
 * that assertion iterated 30 deduplicated strings and 39 models rode along on a
 * sibling's section being present. `orders` alone stands for twelve: a bundle
 * that renders `Order` and silently drops `Claim`, `Shipment`, `SlotBooking`,
 * `LegalDocument` and the rest passed it, every time, for as long as `Order`
 * kept working.
 *
 * The section is the container. What a person is owed is the ROWS, and the only
 * honest way to ask whether a row arrives is to write one and go looking for it.
 *
 * ## What each assertion here actually does
 *
 * `export-bundle-furnishing.ts` holds one factory per model. Each writes at
 * least one row for the subject carrying a **witness** — a string unique to that
 * run and to that model — and states in `witnessedBy` how the witness is
 * recognised. The rule is that the witness appears in **that model's own
 * section**, not anywhere in the document: a row rendered into the wrong section
 * is also a defect, and a document-wide search would call it a pass.
 *
 * ## Two things this file guards about ITSELF
 *
 * A per-model rule is only worth its corpus, which is the lesson #688 and #691
 * both turned on. So before any verdict:
 *
 *  - the registry's keys are checked **against `sectionOf()`** in both
 *    directions, so a model with no factory fails as _"nothing furnishes this
 *    model"_ rather than passing on a section a sibling filled; and
 *  - every factory must actually write its row. A factory that throws is
 *    reported as a factory failure, never as an absent row — the two have
 *    completely different fixes and only one of them is a defect in the bundle.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { resetDatabase } = await import("../helpers/db.js");
const { asUser } = await import("../helpers/actors.js");
const { buildExportBundle } = await import("../../src/services/privacy/export-bundle.js");
const { sectionOf } = await import("../../src/services/privacy/export-sections.js");
const { FURNISHES, OWED, ghostModels, newTag } = await import("./export-bundle-furnishing.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const MAPPED = Object.keys(sectionOf());
const REGISTRY = "test/integration/export-bundle-furnishing.ts";

describe("the registry covers what the bundle claims (#693)", () => {
  it("🔒 every model the bundle maps has a factory or is owed, in writing", () => {
    const unfurnished = MAPPED.filter((m) => !(m in FURNISHES) && !(m in OWED));
    expect(
      unfurnished,
      "nothing furnishes these models, so no assertion below can be about them. Add a factory " +
        `in \`${REGISTRY}\`, or declare them in OWED with the reason:\n  ` +
        unfurnished.join("\n  "),
    ).toEqual([]);
  });

  it("🔒 the registry names no model the bundle does not map", () => {
    // The other direction, and it is not symmetry for its own sake: a factory
    // for a model no longer in `sectionOf()` writes rows nobody checks and reads
    // as coverage on the count below.
    expect(
      ghostModels(),
      "furnished (or owed) and not mapped to any section — a factory nothing can assert on",
    ).toEqual([]);
  });

  it("🔒 every furnishing says how its witness is recognised", () => {
    for (const [model, furnishing] of Object.entries(FURNISHES)) {
      expect(furnishing.witnessedBy.length, `${model} needs a written witness`).toBeGreaterThan(10);
    }
  });

  it("🔒 every deferral gives a reason, and the count is visible in the output", () => {
    for (const [model, reason] of Object.entries(OWED)) {
      expect(reason.length, `${model} is owed and needs a written reason`).toBeGreaterThan(20);
    }
    // Stated as an assertion rather than a comment so a run REPORTS the subset:
    // `expected 69 to be 69` is a sentence about coverage that survives being
    // skim-read, and it changes the day somebody defers a model.
    expect(
      Object.keys(FURNISHES).length + Object.keys(OWED).length,
      `${Object.keys(FURNISHES).length} of ${MAPPED.length} models furnished; ` +
        `${Object.keys(OWED).length} owed and listed in \`${REGISTRY}\``,
    ).toBe(MAPPED.length);
  });
});

describe("every mapped model's own rows reach its own section (#693)", () => {
  it("a bundle for a fully furnished account carries a row from all 69", async () => {
    const user = await asUser(app, { firstName: "Sara", lastName: "Ahmadi" });
    const ctx = {
      userId: user.id,
      email: user.email,
      tag: newTag(),
      cache: new Map<string, unknown>(),
    };

    // Sequential on purpose: the factories share lazily-built roots (one order,
    // one cart, one wallet), and `once()` is not a lock.
    const witnesses = new Map<string, string>();
    const brokenFactories: string[] = [];
    for (const [model, furnishing] of Object.entries(FURNISHES)) {
      try {
        witnesses.set(model, await furnishing.furnish(ctx));
      } catch (error) {
        brokenFactories.push(
          `${model}: ${(error as Error).message.split("\n").slice(-3).join(" ")}`,
        );
      }
    }
    expect(
      brokenFactories,
      "these factories could not write their row at all. That is a broken FIXTURE, not a missing " +
        `section — fix it in \`${REGISTRY}\` before reading anything below:\n  ` +
        brokenFactories.join("\n  "),
    ).toEqual([]);

    // Two models in ONE section furnished with the same witness prove nothing
    // about either: whichever renders first satisfies both, which is the vacuous
    // pass this whole file exists to end, one level down. Across sections it is
    // fine and sometimes unavoidable — `UserRelation` and `EntryVisit` are both
    // exported as the id of the entry involved, and each is checked only inside
    // its own section.
    const collisions = [...witnesses.entries()]
      .filter(([model, value], _i, all) =>
        all.some(
          ([other, otherValue]) =>
            other !== model && otherValue === value && sectionOf()[other] === sectionOf()[model],
        ),
      )
      .map(([model, value]) => `${model} → ${value} (sections.${sectionOf()[model]})`);
    expect(
      collisions,
      "two models in the same section were furnished with the SAME witness, so one of them would " +
        "pass on the other's row:\n  " +
        collisions.join("\n  "),
    ).toEqual([]);

    const bundle = await buildExportBundle(user.id);

    const missing: string[] = [];
    for (const [model, value] of witnesses) {
      const section = sectionOf()[model]!;
      const rendered = JSON.stringify(bundle.sections[section] ?? null);
      if (!rendered.includes(value)) {
        missing.push(`${model} → sections.${section} (${FURNISHES[model]!.witnessedBy})`);
      }
    }
    expect(
      missing,
      "a row was written for each of these and the section it is mapped to does not contain it. " +
        "The section EXISTS — that is what made this invisible — and the person's row is not in " +
        "it. Render the model in `export-bundle.ts` or `export-records.ts` under the section " +
        "named here, or move its `sectionOf()` entry to the section that does render it:\n  " +
        missing.join("\n  "),
    ).toEqual([]);
  }, 120_000);
});
