import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  idsFrom,
  isRecordedRead,
  witnessRead,
  type VisitReadBuffer,
} from "../../src/services/security/support-visit-recording.js";
import { personalData } from "../../src/services/privacy/personal-data.js";
import { withoutComments as stripComments } from "../endpoint/_meta/org-scope-predicates.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * 🔴 The declared set is CLOSED, and it names a classification (T64.3 AC 3, AC 9).
 *
 * R64.2 is that this task becomes "log every GET" by drift, because that is the
 * easy implementation and it is the one that turns the audit log into a second
 * copy of the customer database — held longer, and read by a wider group.
 *
 * The structural half below is what stands between the two, and it asserts
 * something stronger than a list: that the recorder names **no model at all**.
 * A file with no model names in it cannot grow a feature list, and a set with
 * no members cannot fall behind the classification it claims to follow. That is
 * also the whole of AC 9 — a model declared personal by a milestone written
 * next year is covered the day it declares it, because there is nothing here to
 * update.
 */

const SOURCE = readFileSync(
  join(import.meta.dirname, "../../src/services/security/support-visit-recording.ts"),
  "utf8",
);

/** The source with its comments removed — the prose names models on purpose. */
const CODE = stripComments(SOURCE);

function buffer(): VisitReadBuffer {
  return {
    visitId: "v1",
    subjectUserId: "u1",
    route: "/x",
    total: 0,
    models: new Set(),
    personal: [],
  };
}

describe("🔴 the recorder names no model (AC 3, AC 9)", () => {
  it("mentions not one Prisma model in its executable code", () => {
    // Every model in the schema, checked as a whole word. The moment somebody
    // writes `model === "Order"` or adds `EXTRA = ["CaseDocument"]`, the set has
    // stopped being a classification and started being a feature list.
    const named = Object.keys(personalData()).filter((model) =>
      new RegExp(`\\b${model}\\b`).test(CODE),
    );
    expect(
      named,
      "the recorder must decide by CLASSIFICATION, never by naming a model. A named model is " +
        "the first member of the list AC 9 exists to refuse:\n  " +
        named.join("\n  "),
    ).toEqual([]);
  });

  it("asks `personal-data.ts` and nothing else", () => {
    // The positive half: it is not that the file names nothing, it is that the
    // one thing it consults is the classification.
    expect(CODE).toMatch(/personalData\(\)\[[^\]]+\]\?\.holds === "personal"/);
  });

  it("the corpus behind that claim is real", () => {
    // A vacuous version of the test above would pass on an empty map.
    expect(Object.keys(personalData()).length).toBeGreaterThan(150);
    expect(
      Object.values(personalData()).filter((e) => e.holds === "personal").length,
    ).toBeGreaterThan(50);
  });
});

describe("the three surfaces the owner named are covered by the rule (D64.3)", () => {
  it("covers personal data, case documents and order history — with no entry for any of them", () => {
    // The finding: the owner named three surfaces and the last two turned out
    // to be instances of the first. If any of these ever stops being personal,
    // this fails and says which — which is the right failure, because the
    // surface would then be silently uncovered.
    for (const model of ["Case", "CaseDocument", "Order", "Address"]) {
      expect(isRecordedRead(model), `${model} must be covered by the classification`).toBe(true);
    }
  });

  it("does NOT record a read of something that holds nothing", () => {
    // The other direction, and it is the one that keeps the table small.
    for (const model of ["Setting", "ContentType", "Currency"]) {
      expect(isRecordedRead(model), `${model} must not be recorded`).toBe(false);
    }
  });

  it("records nothing for a model the map has never heard of", () => {
    // Fail-CLOSED in the direction that matters here: an unknown model is not
    // secretly logged. `personal-data.test.ts` is what refuses an unclassified
    // model in the first place, so this can never be a silent gap.
    expect(isRecordedRead("NoSuchModel")).toBe(false);
  });
});

describe("what a witnessed read remembers", () => {
  it("counts every row and keeps a row only for the personal ones", () => {
    const b = buffer();
    witnessRead(b, "Setting", [{ id: "s1" }, { id: "s2" }]);
    witnessRead(b, "Order", [{ id: "o1" }, { id: "o2" }, { id: "o3" }]);
    expect(b.total).toBe(5);
    expect(b.models).toEqual(new Set(["Setting", "Order"]));
    // 🔒 Three rows, and every one of them is a model name and an id.
    expect(b.personal).toEqual([
      { model: "Order", recordId: "o1" },
      { model: "Order", recordId: "o2" },
      { model: "Order", recordId: "o3" },
    ]);
  });

  it("🔒 keeps no field and no value from the row it saw", () => {
    // A log that copied the data it protects would be a second breach surface.
    const b = buffer();
    witnessRead(b, "Order", [{ id: "o1", totalCents: 9999, buyerEmail: "ada@example.com" }]);
    const serialised = JSON.stringify(b.personal);
    expect(serialised).not.toContain("9999");
    expect(serialised).not.toContain("ada@example.com");
    expect(b.personal).toEqual([{ model: "Order", recordId: "o1" }]);
  });

  it("remembers a read whose result named no id", () => {
    // A `select` of two columns still tells a reviewer that this visit read
    // customers, which is most of the answer.
    const b = buffer();
    witnessRead(b, "Order", [{ totalCents: 1 }]);
    expect(b.personal).toEqual([{ model: "Order", recordId: null }]);
  });

  it("remembers nothing at all for a miss", () => {
    const b = buffer();
    witnessRead(b, "Order", null);
    expect(b.total).toBe(0);
    expect(b.personal).toEqual([]);
  });
});

describe("ids are read without assuming a shape", () => {
  it("handles one row, many rows, a miss and a scalar", () => {
    expect(idsFrom({ id: "a" })).toEqual(["a"]);
    expect(idsFrom([{ id: "a" }, { id: "b" }])).toEqual(["a", "b"]);
    expect(idsFrom([])).toEqual([]);
    expect(idsFrom(null)).toEqual([]);
    expect(idsFrom(7)).toEqual([]);
    expect(idsFrom({ total: 3 })).toEqual([null]);
  });
});
