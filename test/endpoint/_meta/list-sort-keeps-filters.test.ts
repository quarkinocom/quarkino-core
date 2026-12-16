import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { REPO_ROOT, readSource, sourceFiles, withoutComments } from "./org-scope-predicates.js";
import { functionBlocks } from "./function-blocks.js";

/**
 * A list's sort may not be answered before its filters are resolved (#951).
 *
 * 🔴 `GET /admin/support-visits?sort=-recordsRead&operatorId=A` returned
 * operator **B**'s visits, ordered correctly, with a plausible total counting
 * every row in `support_visit_stats`. The volume sorts are answered by a
 * different table, so they were routed to an inverted query **before the
 * contract resolved** — and that early `return` carried a column, a direction
 * and a page, and no `where` at all. `operatorId`, `subjectId`, the date window
 * and `dateCalendar` were all discarded, and nothing in the response suggested
 * it. The caller is a reviewer.
 *
 * It also dropped every visit with no counter row, from the page and from the
 * total — precisely the set where read-recording FAILED, which the feature
 * renders as `volume: null`. "Show me the heaviest visits" is how somebody goes
 * looking for a visit that looks wrong, and it was the one query that could not
 * see them.
 *
 * ## What this rule can and cannot see
 *
 * It is the STRUCTURAL half, stated plainly: a function that resolves a list
 * contract must not `return` before it does. That catches the shape #951 had —
 * a branch taken ahead of the resolution — and it does **not** check that the
 * branch then uses the `where` it could now see. A function could resolve the
 * contract, ignore the result and return the same wrong answer, and this rule
 * would pass.
 *
 * The behavioural half is W7.23 AC1's matrix in
 * `test/endpoint/admin/support-visits.test.ts`: every filter the contract
 * declares against every sort it declares, with the sorts read from the
 * contract. **Both were done** — the AC allowed either, and the two answer
 * different questions: this one covers every list at once and cannot see intent,
 * the matrix covers one list exactly and cannot generalise.
 */

/** Files that resolve a list contract at all. */
function contractResolvers(): { file: string; source: string }[] {
  return sourceFiles()
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .map((file) => ({ file, source: withoutComments(readSource(file)) }))
    .filter((entry) => /\w+ListContract\.resolve\(/.test(entry.source));
}

/** Blocks that return before they resolve, as `<file>::<function>`. */
export function returnsBeforeResolving(source: string, file = ""): string[] {
  const offenders: string[] = [];
  for (const block of functionBlocks(source)) {
    const resolvedAt = block.source.search(/\w+ListContract\.resolve\(/);
    if (resolvedAt === -1) continue;
    // A `return` that is textually the resolution's own is not an early one:
    // `return listBy(…, contract.resolve(query))` is a single expression.
    const before = block.source.slice(0, resolvedAt);
    if (/(^|\n)\s*return[\s;]/.test(before)) {
      offenders.push(file ? `${file}::${block.name}` : block.name);
    }
  }
  return offenders;
}

/**
 * Functions allowed to return before resolving, each with the reason.
 *
 * Empty, and that is why the positive control below exists. A rule whose
 * offender set is empty is a rule that has never been observed to fire.
 */
const ALLOWED: Readonly<Record<string, string>> = {};

describe("a list's sort is answered after its filters, not before (#951)", () => {
  const resolvers = contractResolvers();

  it("🔴 finds the list services it is meant to be scanning", () => {
    // Without this the rule passes on a matcher that matched nothing — the
    // failure mode every source-scanning guard in this suite has had.
    expect(resolvers.length, "no list-contract resolvers found").toBeGreaterThan(5);
  });

  it("🔴 no list service returns before its contract resolves", () => {
    const offenders = resolvers
      .flatMap((entry) => returnsBeforeResolving(entry.source, entry.file.replace(REPO_ROOT, "")))
      .filter((offender) => !(offender in ALLOWED));
    expect(
      offenders,
      "a list function returns before resolving its contract, so that branch answers with " +
        "whatever `where` it built for itself — which is #951: `?sort=-recordsRead&operatorId=A` " +
        "answered with operator B's visits. Resolve first, then branch, and pass the `where` in.\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("🔴 the positive control — the matcher finds the shape #951 actually had", () => {
    // The rule's offender set is empty after the repair, so without this it
    // could be a regex that matches nothing at all.
    const before = `
async function listSupportVisits(query) {
  const volume = VOLUME_SORTS[(query.sort ?? "").replace(/^-/, "")];
  if (volume) {
    return listByVolume(volume, "desc", resolvePage(query));
  }
  const { where, orderBy, page } = supportVisitListContract.resolve(query, context);
  return { where, orderBy, page };
}
`;
    expect(returnsBeforeResolving(before)).toEqual(["listSupportVisits"]);

    // …and does not fire on the repaired shape, where the branch comes after.
    const after = `
async function listSupportVisits(query) {
  const { where, orderBy, page } = supportVisitListContract.resolve(query, context);
  const volume = VOLUME_SORTS[(query.sort ?? "").replace(/^-/, "")];
  if (volume) {
    return listByVolume(volume, "desc", where, page);
  }
  return { where, orderBy, page };
}
`;
    expect(returnsBeforeResolving(after)).toEqual([]);
  });

  it("🔴 and the real repair is the shape the control describes", () => {
    // The control above is a fixture. This asserts the fixture describes the
    // file: a fixture that drifts from the code it stands for is a control
    // measuring itself.
    const source = withoutComments(
      readFileSync(`${REPO_ROOT}/src/services/security/support-visit.service.ts`, "utf8"),
    );
    expect(returnsBeforeResolving(source)).toEqual([]);
    const listing = functionBlocks(source).find((block) => block.name === "listSupportVisits");
    expect(listing, "listSupportVisits not found").toBeDefined();
    expect(listing!.source.indexOf("supportVisitListContract.resolve(")).toBeLessThan(
      listing!.source.indexOf("VOLUME_SORTS["),
    );
  });
});
