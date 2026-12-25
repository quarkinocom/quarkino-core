import { describe, expect, it } from "vitest";
import { composeUnits } from "../../src/modules/composition.js";
import { runInComposition } from "../../src/modules/composed.js";
import { defineModule } from "../../src/modules/define.js";
import { MODULES } from "../../src/modules/index.js";
import { selectModules } from "../../src/modules/selection.js";
import {
  definePersonSummary,
  summariesForList,
  summariesForPerson,
  type PersonSummary,
} from "../../src/services/user/person-summary.js";

/** The `personSummaries` slot's contract (#222). What the first-party ones answer is `test/endpoint/admin/user-summaries.test.ts`. */

const summary = (changes: Partial<PersonSummary> = {}): PersonSummary => ({
  key: "probe_person.visits",
  permission: "users.view",
  forList: (ids) => Promise.resolve(new Map(ids.map((id) => [id, { count: 1 }]))),
  forPerson: () => Promise.resolve({ count: 1 }),
  ...changes,
});
const composing = (...summaries: PersonSummary[]) =>
  composeUnits(
    selectModules([
      ...MODULES.modules,
      defineModule({
        id: "probe_person",
        label: "Person probe",
        description: "What a module says about a person.",
        contributes: { personSummaries: summaries },
      }),
    ]).units,
  );
/** This test's own: the modules of the app say theirs beside them. */
const probes = (read: object) => Object.keys(read).filter((key) => key.startsWith("probe_person."));
const reader = (...grants: string[]) => ({ organizationId: "org_root", grants });

describe("personSummaries (#222)", () => {
  it("refuses a definition that says no key, no permission or nothing", () => {
    expect(() => definePersonSummary(summary({ key: "visits" }))).toThrow(/its key is/);
    expect(() => definePersonSummary(summary({ permission: " " }))).toThrow(/permission/);
    expect(() => definePersonSummary(summary({ forPerson: undefined as never }))).toThrow(
      /forPerson/,
    );
  });

  it("refuses a key of another unit's", () => {
    expect(() => composing(summary({ key: "commerce.visits" }))).toThrow(/person summary/);
  });

  it("🔒 is read only by whoever holds the permission it names", async () => {
    const composition = composing(summary());
    const read = (...grants: string[]) =>
      runInComposition(composition, async () => ({
        person: probes(await summariesForPerson("u1", reader(...grants))),
        list: probes((await summariesForList(["u1"], reader(...grants))).get("u1")!),
      }));
    expect(await read("users.view")).toEqual({
      person: ["probe_person.visits"],
      list: ["probe_person.visits"],
    });
    expect(await read("media.view")).toEqual({ person: [], list: [] });
  });

  it("one that fails is left out, and the rest are answered", async () => {
    const composition = composing(
      summary({ key: "probe_person.broken", forPerson: () => Promise.reject(new Error("no")) }),
      summary(),
    );
    const read = await runInComposition(composition, () =>
      summariesForPerson("u1", reader("users.view")),
    );
    expect(probes(read)).toEqual(["probe_person.visits"]);
    expect(read["probe_person.visits"]).toEqual({ count: 1 });
  });
});
