import { describe, expect, it } from "vitest";
import {
  compare,
  exitCodeOf,
  median,
  summaryMarkdown,
  type Sample,
} from "../../scripts/perf/compare/verdict.js";

/**
 * The verdict of `npm run perf:compare`: paired ratios per round, red only
 * when an endpoint's whole spread is above the threshold, and the cases that
 * are messages rather than a red run.
 */

const CONTROL = "GET /health";
const OK = { "200": 100 };

function sample(
  id: string,
  side: "base" | "head",
  round: number,
  p50: number,
  extra: Partial<Sample> = {},
): Sample {
  return { id, side, round, p50, p95: p50 * 1.4, ok: 1, statuses: OK, ...extra };
}

/** One endpoint over rounds: base and head p50 per round. */
function pairs(id: string, base: number[], head: number[]): Sample[] {
  return [
    ...base.map((p50, i) => sample(id, "base", i + 1, p50)),
    ...head.map((p50, i) => sample(id, "head", i + 1, p50)),
  ];
}

const control = pairs(CONTROL, [2, 2, 2, 2], [2, 2, 2, 2]);

describe("perf:compare verdict", () => {
  it("takes the median of an odd and an even list", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it("is red when an endpoint's smallest paired ratio is above the threshold", () => {
    const result = compare(
      [...control, ...pairs("GET /cart/", [20, 30, 22, 25], [30, 45, 33, 37])],
      { threshold: 1.25, controlId: CONTROL },
    );
    const row = result.rows.find((r) => r.id === "GET /cart/")!;
    expect(row.ratioP50!.min).toBeCloseTo(1.48, 2);
    expect(row.verdict).toBe("red");
    expect(result.red).toBe(true);
    expect(exitCodeOf(result)).toBe(1);
  });

  it("pairs by round, so noise that moves both sides of a round cancels", () => {
    // The machine got twice as slow in round 2, for both builds alike.
    const result = compare(
      [...control, ...pairs("GET /catalog/products", [20, 40, 20, 20], [21, 42, 21, 21])],
      { threshold: 1.25, controlId: CONTROL },
    );
    const row = result.rows.find((r) => r.id === "GET /catalog/products")!;
    expect(row.ratioP50!.max).toBeCloseTo(1.05, 2);
    expect(row.verdict).toBe("ok");
  });

  it("is not red when only part of the spread is above the threshold", () => {
    const result = compare(
      [...control, ...pairs("GET /cart/", [20, 20, 20, 20], [30, 22, 21, 31])],
      { threshold: 1.25, controlId: CONTROL },
    );
    expect(result.rows.find((r) => r.id === "GET /cart/")!.verdict).toBe("ok");
    expect(result.red).toBe(false);
    expect(exitCodeOf(result)).toBe(0);
  });

  it("does not let one stalled round hide a slowdown", () => {
    // A hosted run's real numbers: a 15 ms sleep on the cart read 1.20, 1.06,
    // 1.28 and 1.30; the 1.06 round alone must not clear it.
    const result = compare(
      [...control, ...pairs("GET /cart/", [46, 47, 46, 46], [55, 50, 59, 60])],
      { threshold: 1.1, controlId: CONTROL },
    );
    const row = result.rows.find((r) => r.id === "GET /cart/")!;
    expect(row.ratioP50!.min).toBeCloseTo(1.06, 2);
    expect(row.ratioP50!.low).toBeCloseTo(1.2, 2);
    expect(row.verdict).toBe("red");
  });

  it("does not let one wild round make an unchanged endpoint red", () => {
    // Against a base with the same server code, one round reached 1.23.
    const result = compare(
      [...control, ...pairs("GET /admin/people/", [38, 38, 38, 38], [38, 47, 37, 38])],
      { threshold: 1.1, controlId: CONTROL },
    );
    const row = result.rows.find((r) => r.id === "GET /admin/people/")!;
    expect(row.ratioP50!.max).toBeCloseTo(1.24, 2);
    expect(row.verdict).toBe("ok");
  });

  it("reads the whole spread when there are fewer than four rounds", () => {
    const result = compare(
      [...control.filter((s) => s.round <= 3), ...pairs("GET /cart/", [20, 20, 20], [30, 30, 21])],
      { threshold: 1.25, controlId: CONTROL },
    );
    expect(result.rows.find((r) => r.id === "GET /cart/")!.verdict).toBe("ok");
  });

  it("calls a run inconclusive, not red, when the control moved over its whole spread", () => {
    const result = compare(
      [
        ...pairs(CONTROL, [2, 2, 2, 2], [3, 3, 3, 3]),
        ...pairs("GET /cart/", [20, 20, 20, 20], [30, 30, 30, 30]),
      ],
      { threshold: 1.25, controlId: CONTROL },
    );
    expect(result.inconclusive).toBe(true);
    expect(result.rows.find((r) => r.id === "GET /cart/")!.verdict).toBe("inconclusive");
    expect(exitCodeOf(result)).toBe(0);
  });

  it("names an operation the base answers 404 to as new, with no ratio", () => {
    const result = compare(
      [
        ...control,
        ...[1, 2].map((r) =>
          sample("GET /cart/suggestions", "base", r, 1, { statuses: { "404": 50 }, ok: 0 }),
        ),
        ...[1, 2].map((r) => sample("GET /cart/suggestions", "head", r, 8)),
      ],
      { threshold: 1.25, controlId: CONTROL },
    );
    const row = result.rows.find((r) => r.id === "GET /cart/suggestions")!;
    expect(row.verdict).toBe("head-only");
    expect(row.ratioP50).toBeNull();
    expect(result.red).toBe(false);
  });

  it("says the base cannot run on the head's schema when it answers 5xx, and is not red", () => {
    const result = compare(
      [
        ...control,
        ...[1, 2].map((r) =>
          sample("GET /admin/orders/", "base", r, 3, { statuses: { "500": 50 }, ok: 0 }),
        ),
        ...[1, 2].map((r) => sample("GET /admin/orders/", "head", r, 30)),
      ],
      { threshold: 1.25, controlId: CONTROL },
    );
    expect(result.baseCannotRun).toEqual(["GET /admin/orders/"]);
    expect(result.red).toBe(false);
    expect(
      summaryMarkdown(result, { base: "v1", head: "abc", seconds: 5, connections: 10 }),
    ).toContain("cannot run on the head's schema");
  });

  it("calls a base refused with a 401 an expired session, not a schema it cannot read", () => {
    // A hosted run's round 6: the session outlived, the base answered 401 throughout.
    const result = compare(
      [
        ...control,
        ...pairs("GET /admin/entries/", [70, 70, 70, 70], [70, 70, 70, 70]).map((s) =>
          s.side === "base" && s.round === 4 ? { ...s, ok: 0, statuses: { "401": 28629 } } : s,
        ),
      ],
      { threshold: 1.1, controlId: CONTROL },
    );
    const row = result.rows.find((r) => r.id === "GET /admin/entries/")!;
    expect(row.verdict).toBe("untrusted");
    expect(row.note).toContain("expired");
    expect(result.baseCannotRun).toEqual([]);
  });

  it("does not trust a head that answered with errors", () => {
    const result = compare(
      [
        ...control,
        ...pairs("GET /cart/", [20, 20], [1, 1]).map((s) =>
          s.side === "head" ? { ...s, ok: 0.5, statuses: { "200": 50, "500": 50 } } : s,
        ),
      ],
      { threshold: 1.25, controlId: CONTROL },
    );
    expect(result.rows.find((r) => r.id === "GET /cart/")!.verdict).toBe("untrusted");
  });

  it("shows the median over all endpoints beside the control, without dividing by it", () => {
    const result = compare(
      [
        ...pairs(CONTROL, [2, 2], [2, 2]),
        ...pairs("GET /a", [10, 10], [20, 20]),
        ...pairs("GET /b", [10, 10], [20, 20]),
      ],
      { threshold: 1.25, controlId: CONTROL },
    );
    expect(result.overall!.median).toBe(2);
    // Both are still red: a slowdown that touched everything is not hidden.
    expect(result.rows.filter((r) => r.verdict === "red").map((r) => r.id)).toEqual([
      "GET /a",
      "GET /b",
    ]);
  });

  it("puts the query counts in the table", () => {
    const result = compare([...control, ...pairs("GET /cart/", [20, 20], [20, 20])], {
      threshold: 1.25,
      controlId: CONTROL,
      queries: [{ id: "GET /cart/", base: 15, head: 18 }],
    });
    const markdown = summaryMarkdown(result, {
      base: "v1",
      head: "abc",
      seconds: 5,
      connections: 10,
    });
    expect(markdown).toContain("| `GET /cart/` |");
    expect(markdown).toContain("15 → 18");
    expect(markdown).toContain("✅ Nothing is slower");
  });

  const meta = { base: "v1", head: "abc", seconds: 5, connections: 10 };
  /** The summary's headline: the line under its title, which a reader sees first. */
  const headlineOf = (markdown: string) => markdown.split("\n")[2]!;

  it("fails a run with an untrusted row, and never says nothing is slower", () => {
    // The admin session expired in the last round: that endpoint was not measured.
    const result = compare(
      [
        ...control,
        ...pairs("GET /cart/", [20, 20, 20, 20], [20, 20, 20, 20]),
        ...pairs("GET /admin/entries/", [70, 70, 70, 70], [70, 70, 70, 70]).map((s) =>
          s.side === "base" && s.round === 4 ? { ...s, ok: 0, statuses: { "401": 500 } } : s,
        ),
      ],
      { threshold: 1.1, controlId: CONTROL },
    );
    const headline = headlineOf(summaryMarkdown(result, meta));
    expect(headline).not.toContain("✅");
    expect(headline).toContain("`GET /admin/entries/`");
    expect(headline).toContain("not measured");
    expect(exitCodeOf(result)).toBe(1);
  });

  it("names a red row beside a base that cannot run, and fails", () => {
    const result = compare(
      [
        ...control,
        ...pairs("GET /cart/", [20, 20, 20, 20], [30, 30, 30, 30]),
        ...[1, 2, 3, 4].map((r) =>
          sample("GET /admin/orders/", "base", r, 3, { statuses: { "500": 50 }, ok: 0 }),
        ),
        ...[1, 2, 3, 4].map((r) => sample("GET /admin/orders/", "head", r, 30)),
      ],
      { threshold: 1.1, controlId: CONTROL },
    );
    const headline = headlineOf(summaryMarkdown(result, meta));
    expect(headline).toContain("cannot run on the head's schema");
    expect(headline).toContain("🔴");
    expect(headline).toContain("`GET /cart/`");
    expect(exitCodeOf(result)).toBe(1);
  });

  it("keeps a base that cannot run, with nothing else wrong, a message that passes", () => {
    const result = compare(
      [
        ...control,
        ...pairs("GET /cart/", [20, 20, 20, 20], [20, 20, 20, 20]),
        ...[1, 2, 3, 4].map((r) =>
          sample("GET /admin/orders/", "base", r, 3, { statuses: { "500": 50 }, ok: 0 }),
        ),
        ...[1, 2, 3, 4].map((r) => sample("GET /admin/orders/", "head", r, 30)),
      ],
      { threshold: 1.1, controlId: CONTROL },
    );
    const headline = headlineOf(summaryMarkdown(result, meta));
    expect(headline).toContain("cannot run on the head's schema");
    expect(headline).not.toContain("✅");
    expect(exitCodeOf(result)).toBe(0);
  });
});
