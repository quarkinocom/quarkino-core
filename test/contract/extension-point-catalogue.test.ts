import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  catalogueProblems,
  renderCatalogue,
  renderExtensionPoints,
} from "../../scripts/extension-points/render.js";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { declareSlot } from "../../src/modules/declared-slots.js";
import { defineModule } from "../../src/modules/define.js";
import {
  deprecatedUses,
  deprecationWarnings,
  extensionPointCatalogue,
} from "../../src/modules/extension-points.js";
import { FIRST_PARTY_UNITS } from "../../src/modules/first-party-units.js";
import { MODULES } from "../../src/modules/index.js";
import type { CompositionUnit } from "../../src/modules/types.js";
import { defineDecoratable, defineDecorator } from "../../src/services/decoration/define.js";
import { decorated } from "../../src/services/decoration/registry.js";
import { defineDomainEvent, defineEventHandler } from "../../src/services/events/define.js";
import { handlersOf } from "../../src/services/events/registry.js";
import { defineStrategy, defineStrategySlot } from "../../src/services/strategies/define.js";
import { strategyFor } from "../../src/services/strategies/registry.js";
import { defineFilterPoint, defineValueFilter } from "../../src/services/value-filters/define.js";
import { applyValueFilters } from "../../src/services/value-filters/registry.js";

/**
 * The extension-point contract (M76 T76.7): every slot, event, filter point,
 * strategy slot and decoratable call is one row of a catalogue, with an id, a
 * kind, a stability, the version it was opened in and the test that holds the
 * core to it. A deprecated point keeps working: what a module contributes to
 * it is handed to its replacement, counted, and reported.
 */

const REPO = join(import.meta.dirname, "../..");
const read = (path: string) =>
  existsSync(join(REPO, path)) ? readFileSync(join(REPO, path), "utf8") : undefined;

// The real kernel: its languages and models are what any composition needs.
const KERNEL = FIRST_PARTY_UNITS[0]!;
const compose = (...modules: CompositionUnit[]) => composeUnits([KERNEL, ...modules]);

describe("the catalogue (AC1)", () => {
  const points = extensionPointCatalogue(composeUnits(MODULES.units));

  it("holds a point of every kind", () => {
    expect([...new Set(points.map((point) => point.kind))].sort()).toEqual([
      "decoratable",
      "event",
      "filter",
      "slot",
      "strategy",
    ]);
    expect(points.length).toBeGreaterThan(50);
  });

  it("gives every point an id of its owner's, a stability, a version and a contract test", () => {
    const ids = points.map((point) => point.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const point of points) {
      expect(point.id.startsWith(`${point.owner}.`), point.id).toBe(true);
      expect(["experimental", "stable", "deprecated"], point.id).toContain(point.stability);
      expect(point.since, point.id).toMatch(/^\d+\.\d+\.\d+$/);
      expect(point.contractTest, point.id).toMatch(/^test\/.+\.test\.ts$/);
    }
  });

  it("is written only when every point's contract test is there and names it", () => {
    expect(catalogueProblems(MODULES.units, read)).toEqual([]);
  });

  it("lists a point with no contract test, one whose test is gone, and one its test never names", () => {
    const untested = defineFilterPoint<string, object>({
      id: "probe_cat.word.build",
      since: "1.0.0",
      description: "A point nobody tests.",
      accepts: (value) => typeof value === "string",
    });
    const gone = defineDecoratable<() => void>({
      id: "probe_cat.thing.run",
      since: "1.0.0",
      description: "A call whose test was deleted.",
      contractTest: "test/contract/was-here.test.ts",
    });
    const unnamed = defineDomainEvent<Record<string, never>>({
      key: "probe_cat.thing.happened",
      since: "1.0.0",
      description: "An event its test never mentions.",
      contractTest: "test/contract/extension-points.test.ts",
      schema: { type: "object", additionalProperties: false, properties: {} },
    });
    const probe = defineModule({
      id: "probe_cat",
      label: "Probe catalogue",
      description: "Three points, each missing its proof another way.",
      contributes: { filterPoints: [untested], decoratables: [gone], domainEvents: [unnamed] },
    });
    const problems = catalogueProblems([...MODULES.units, probe], read);
    expect(problems).toEqual([
      'The event "probe_cat.thing.happened" names test/contract/extension-points.test.ts, which never mentions "probe_cat.thing.happened".',
      'The filter "probe_cat.word.build" names no contract test.',
      'The decoratable "probe_cat.thing.run" names the contract test test/contract/was-here.test.ts, which is not there.',
    ]);
  });

  it("is on the page and in the machine's list, row for row", () => {
    const page = renderExtensionPoints(MODULES.units);
    const published = JSON.parse(renderCatalogue(MODULES.units)) as {
      points: { id: string; kind: string; stability: string; since: string }[];
    };
    expect(published.points.map((point) => point.id)).toEqual(
      points.map((point) => point.id).sort(),
    );
    for (const point of points) {
      expect(page, point.id).toContain(
        `| \`${point.id}\` | ${point.kind} | ${point.owner} | ${point.stability} | ${point.since} |`,
      );
    }
    // The path of a test is not part of what a module depends on.
    expect(JSON.stringify(published)).not.toContain("contractTest");
  });
});

// --- a deprecated point of each kind, and where its contributions go --------------

const OLD_WORD = defineFilterPoint<string, object>({
  id: "probe_old.word.build",
  since: "1.0.0",
  description: "The word, under its first name.",
  accepts: (value) => typeof value === "string",
  stability: "deprecated",
  deprecatedIn: "1.2.0",
  replacement: "probe_old.word.compose",
});
const WORD = defineFilterPoint<string, object>({
  id: "probe_old.word.compose",
  since: "1.2.0",
  description: "The word.",
  accepts: (value) => typeof value === "string",
});
const LONE = defineFilterPoint<string, object>({
  id: "probe_old.word.retired",
  since: "1.0.0",
  description: "A point going with nothing in its place.",
  accepts: (value) => typeof value === "string",
  stability: "deprecated",
  deprecatedIn: "1.2.0",
});

type Shout = (word: string) => string;
const OLD_CALL = defineDecoratable<Shout>({
  id: "probe_old.word.say",
  since: "1.0.0",
  description: "Saying the word, under its first name.",
  stability: "deprecated",
  deprecatedIn: "1.2.0",
  replacement: "probe_old.word.speak",
});
const CALL = defineDecoratable<Shout>({
  id: "probe_old.word.speak",
  since: "1.2.0",
  description: "Saying the word.",
});

const isShout = (candidate: unknown) => typeof candidate === "function";
const OLD_PORT = defineStrategySlot<Shout>({
  id: "probe_old.word.voice",
  since: "1.0.0",
  description: "A voice, under its first name.",
  defaultKey: "plain",
  implements: isShout,
  stability: "deprecated",
  deprecatedIn: "1.2.0",
  replacement: "probe_old.word.speaker",
});
const PORT = defineStrategySlot<Shout>({
  id: "probe_old.word.speaker",
  since: "1.2.0",
  description: "A voice.",
  defaultKey: "plain",
  implements: isShout,
});

const EMPTY = { type: "object", additionalProperties: false, properties: {} } as const;
const OLD_EVENT = defineDomainEvent<Record<string, never>>({
  key: "probe_old.word.said",
  since: "1.0.0",
  description: "The word was said, under its first name.",
  schema: EMPTY,
  stability: "deprecated",
  deprecatedIn: "1.2.0",
  replacement: "probe_old.word.spoken",
});
const EVENT = defineDomainEvent<Record<string, never>>({
  key: "probe_old.word.spoken",
  since: "1.2.0",
  description: "The word was said.",
  schema: EMPTY,
});

interface ProbeNote {
  readonly key: string;
}
declare module "../../src/modules/contributions.js" {
  interface Contributions {
    readonly probeOldNotes?: readonly ProbeNote[];
    readonly probeNotes?: readonly ProbeNote[];
  }
}
const noteSlot = (slot: "probeOldNotes" | "probeNotes", lifecycle: object = {}) =>
  declareSlot<ProbeNote>({
    slot,
    keyOf: (entry) => entry.key,
    validate: (entry) => {
      if (!entry.key.includes(".")) throw new Error(`"${entry.key}" is not a note's key.`);
    },
    info: {
      definedIn: "test/contract/extension-point-catalogue.test.ts",
      entry: "ProbeNote",
      task: "M76 T76.7",
      contractTest: "test/contract/extension-point-catalogue.test.ts",
      ...lifecycle,
    },
  });

const owner = defineModule({
  id: "probe_old",
  label: "Probe old",
  description: "Declares a deprecated point of each kind, and the one that replaces it.",
  contributes: {
    filterPoints: [OLD_WORD, WORD, LONE],
    decoratables: [OLD_CALL, CALL],
    strategySlots: [OLD_PORT, PORT],
    strategies: [
      defineStrategy(OLD_PORT, { key: "plain", label: "Plain", implementation: (w) => w }),
      defineStrategy(PORT, { key: "plain", label: "Plain", implementation: (w) => w }),
    ],
    domainEvents: [OLD_EVENT, EVENT],
    slots: [
      noteSlot("probeOldNotes", {
        stability: "deprecated",
        deprecatedIn: "1.2.0",
        replacement: "probeNotes",
      }),
      noteSlot("probeNotes", { since: "1.2.0" }),
    ],
    probeNotes: [{ key: "probe_old.own" }],
  },
});

const SEEN: string[] = [];
const user = defineModule({
  id: "probe_user",
  label: "Probe user",
  description: "Written before the rename: every contribution names the old point.",
  dependsOn: ["probe_old"],
  contributes: {
    valueFilters: [
      defineValueFilter(OLD_WORD, { key: "probe_user.exclaim", order: 10, apply: (w) => `${w}!` }),
      defineValueFilter(LONE, { key: "probe_user.retired", order: 10, apply: (w) => `${w}?` }),
    ],
    decorators: [
      defineDecorator(OLD_CALL, {
        key: "probe_user.loud",
        order: 10,
        decorate: (inner) => (word) => inner(word).toUpperCase(),
      }),
    ],
    strategies: [
      defineStrategy(OLD_PORT, {
        key: "whisper",
        label: "Whisper",
        implementation: (word) => word.toLowerCase(),
      }),
    ],
    eventHandlers: [
      defineEventHandler(OLD_EVENT, {
        key: "probe_user.heard",
        description: "Hears the word.",
        handle: () => {
          SEEN.push("heard");
          return Promise.resolve();
        },
      }),
    ],
    probeOldNotes: [{ key: "probe_user.note" }],
  },
});
const mover = defineModule({
  id: "probe_mover",
  label: "Probe mover",
  description: "Written after it: names the new point.",
  dependsOn: ["probe_old"],
  contributes: {
    valueFilters: [
      defineValueFilter(WORD, { key: "probe_mover.twice", order: 20, apply: (w) => w + w }),
    ],
  },
});

describe("a deprecated point (AC2)", () => {
  const composition = compose(owner, user, mover);
  const here = <T>(fn: () => T) => runInComposition(composition, fn);

  it("hands a filter written for it to its replacement, in the replacement's order", () => {
    expect(here(() => applyValueFilters(WORD, "hey", {}))).toBe("hey!hey!");
    // Nothing is left on the old name to run twice.
    expect(here(() => applyValueFilters(OLD_WORD, "hey", {}))).toBe("hey");
  });

  it("leaves a filter where it was when its point names no replacement", () => {
    expect(here(() => applyValueFilters(LONE, "hey", {}))).toBe("hey?");
  });

  it("hands a decorator, an implementation and an event's handler to theirs", () => {
    expect(here(() => decorated(CALL, (word: string) => word)("hey"))).toBe("HEY");
    expect(here(() => strategyFor(PORT, "whisper"))?.("HEY")).toBe("hey");
    expect(here(() => strategyFor(OLD_PORT, "whisper"))).toBeUndefined();
    expect(here(() => handlersOf(EVENT.key)).map((handler) => handler.key)).toEqual([
      "probe_user.heard",
    ]);
    expect(here(() => handlersOf(OLD_EVENT.key))).toEqual([]);
  });

  it("feeds a deprecated slot's entries to the slot that replaces it, after that slot's own", () => {
    expect(
      composition.slot<ProbeNote>("probeNotes").owned.map((o) => `${o.owner}:${o.entry.key}`),
    ).toEqual(["probe_old:probe_old.own", "probe_user:probe_user.note"]);
    expect(composition.slot<ProbeNote>("probeOldNotes").entries).toEqual([]);
  });

  it("holds an entry of the old slot to the new slot's rules", () => {
    const bad = defineModule({
      id: "probe_badnote",
      label: "Probe bad note",
      description: "A note the new slot refuses.",
      dependsOn: ["probe_old"],
      contributes: { probeOldNotes: [{ key: "nodot" }] },
    });
    expect(() => compose(owner, bad)).toThrow(/"probe_badnote" contributes "nodot" to probeNotes/);
  });

  it("counts each use by point, the owner's own aside, and says it once per point", () => {
    const uses = deprecatedUses(composition, [KERNEL, owner, user, mover]);
    expect(uses.map((use) => [use.id, use.kind, use.uses, use.by, use.replacement])).toEqual([
      ["probe_old.probeOldNotes", "slot", 1, ["probe_user"], "probe_old.probeNotes"],
      ["probe_old.word.said", "event", 1, ["probe_user"], "probe_old.word.spoken"],
      ["probe_old.word.build", "filter", 1, ["probe_user"], "probe_old.word.compose"],
      ["probe_old.word.retired", "filter", 1, ["probe_user"], null],
      ["probe_old.word.voice", "strategy", 1, ["probe_user"], "probe_old.word.speaker"],
      ["probe_old.word.say", "decoratable", 1, ["probe_user"], "probe_old.word.speak"],
    ]);
    const warnings = deprecationWarnings(uses);
    expect(warnings).toHaveLength(uses.length);
    expect(warnings[2]).toBe(
      'The filter "probe_old.word.build" is deprecated since 1.2.0, and probe_user still ' +
        'contributes to it (1 entry). They are handed to "probe_old.word.compose"; move them there.',
    );
    expect(warnings[3]).toMatch(/names no replacement: see its upgrade note\.$/);
  });

  it("reports nothing once every unit has moved, and nothing for the first-party units", () => {
    expect(deprecatedUses(compose(owner, mover), [KERNEL, owner, mover])).toEqual([]);
    expect(deprecatedUses(composeUnits(MODULES.units), MODULES.units)).toEqual([]);
  });

  it("is catalogued with the version that deprecated it and what replaces it", () => {
    const row = extensionPointCatalogue(composition).find(
      (point) => point.id === "probe_old.word.build",
    );
    expect(row).toMatchObject({
      stability: "deprecated",
      deprecatedIn: "1.2.0",
      replacement: "probe_old.word.compose",
    });
    const page = renderExtensionPoints([KERNEL, owner, user, mover]);
    expect(page).toContain(
      "| `probe_old.word.build` | filter | probe_old | deprecated | 1.0.0 | 1.2.0 | `probe_old.word.compose` |",
    );
  });
});

describe("what a point may say of itself", () => {
  const point = (lifecycle: object) =>
    defineFilterPoint<string, object>({
      id: "probe_life.word.build",
      since: "1.0.0",
      description: "A point.",
      accepts: (value) => typeof value === "string",
      ...lifecycle,
    });

  it("refuses a deprecation with no version, and a version or a replacement with no deprecation", () => {
    expect(() => point({ stability: "deprecated" })).toThrow(/must say in which version/);
    expect(() => point({ deprecatedIn: "1.2.0" })).toThrow(/is not marked deprecated/);
    expect(() => point({ stability: "stable", replacement: "probe_life.word.other" })).toThrow(
      /names a replacement and is not marked deprecated/,
    );
    expect(() => point({ stability: "beta" })).toThrow(/its stability is one of/);
    expect(() => point({ contractTest: "src/somewhere.ts" })).toThrow(/a test file under test\//);
  });

  it("refuses a replacement that is not composed, that is itself, or that is deprecated too", () => {
    const deprecated = (id: string, replacement: string) =>
      defineFilterPoint<string, object>({
        id,
        since: "1.0.0",
        description: "A point.",
        accepts: (value) => typeof value === "string",
        stability: "deprecated",
        deprecatedIn: "1.2.0",
        replacement,
      });
    const unit = (...filterPoints: ReturnType<typeof deprecated>[]) =>
      defineModule({
        id: "probe_life",
        label: "Probe life",
        description: "Points and their replacements.",
        contributes: { filterPoints },
      });
    expect(() =>
      compose(unit(deprecated("probe_life.a.build", "probe_life.nowhere.build"))),
    ).toThrow(
      /names the replacement "probe_life\.nowhere\.build", which is not another filter point/,
    );
    expect(() => compose(unit(deprecated("probe_life.a.build", "probe_life.a.build")))).toThrow(
      /which is not another filter point/,
    );
    expect(() =>
      compose(
        unit(
          deprecated("probe_life.a.build", "probe_life.b.build"),
          deprecated("probe_life.b.build", "probe_life.a.build"),
        ),
      ),
    ).toThrow(/which is deprecated itself/);
  });

  it("refuses an implementation of a deprecated port that the port replacing it does not accept", () => {
    const strict = defineStrategySlot<Shout>({
      id: "probe_strict.word.speaker",
      since: "1.2.0",
      description: "A voice that must be a function.",
      defaultKey: "plain",
      implements: (candidate) => typeof candidate === "function",
    });
    const loose = defineStrategySlot<unknown>({
      id: "probe_strict.word.voice",
      since: "1.0.0",
      description: "Anything.",
      defaultKey: "plain",
      implements: () => true,
      stability: "deprecated",
      deprecatedIn: "1.2.0",
      replacement: "probe_strict.word.speaker",
    });
    const unit = defineModule({
      id: "probe_strict",
      label: "Probe strict",
      description: "A port tightened by its replacement.",
      contributes: {
        strategySlots: [loose, strict],
        strategies: [
          defineStrategy(strict, { key: "plain", label: "Plain", implementation: (w) => w }),
          defineStrategy(loose, { key: "plain", label: "Plain", implementation: "not a function" }),
        ],
      },
    });
    expect(() => compose(unit)).toThrow(
      /probe_strict\.word\.voice is deprecated for probe_strict\.word\.speaker, which this does not implement/,
    );
  });
});
