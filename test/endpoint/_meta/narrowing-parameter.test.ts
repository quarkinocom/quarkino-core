import { describe, expect, it } from "vitest";
import { readSource, sourceFiles, withoutComments } from "./org-scope-predicates.js";
import { inLayer } from "../../helpers/source-layers.js";

/**
 * A narrowing parameter is required, or it is not a narrowing (#1025).
 *
 * `Entry` has two accessors side by side. `findEntryById(id, {viewer})` has no
 * organisation axis at all; `findEntryInOrganization(id, access)` has one. When
 * #1025 measured them, the call sites ran **32 to 4 in favour of the one that
 * cannot narrow** — it has the shorter call, the more obvious name, and a
 * signature that asks for nothing. Every cross-tenant `Entry` defect found this
 * round is a call to the first one.
 *
 * But having the axis was not enough either. The narrowed sibling read
 *
 * ```ts
 * whereForOrg(access.orgScope ?? "own_org", access.organizationId ?? ROOT_ORGANIZATION_ID)
 * ```
 *
 * so a caller who passed nothing got the root organisation, silently. That was
 * never a leak — the fallback narrows — it was a **false negative**: an operator
 * in another organisation asking about their own entry got `null`, and the
 * service turned it into a 404. It was harmless only because two coincidences
 * stacked: every call site happened to pass an access object, and
 * `Entry.organizationId` defaults to `org_root`, so on a single-tenant instance
 * the fallback was also correct. **Nothing pinned either coincidence.**
 *
 * > A default on a narrowing parameter is a decision made by whoever wrote the
 * > signature, on behalf of every caller who does not think about it.
 *
 * ## Why this one is worth having next to the exemption registry
 *
 * `organization-scope-reads.test.ts` is satisfied by writing a justification.
 * **This one is satisfied only by changing a signature**, and it fires at the
 * commit that writes the accessor rather than at a QA pass six milestones later.
 *
 * ## Bound, stated before the number is read as a result
 *
 * It reads the parameter LIST of exported repository functions, by regular
 * expression, after stripping comments. A narrowing reached through a type alias
 * whose own fields are optional is invisible to it — so this is a floor, and the
 * alias is the next thing to check if a leak of this shape appears anyway.
 */

/** Exported functions of `src/repositories/**`, with their parameter list. */
function repositoryFunctions(): { file: string; name: string; params: string }[] {
  const out: { file: string; name: string; params: string }[] = [];
  for (const file of sourceFiles()) {
    // `sourceFiles()` returns REPO-RELATIVE paths. An earlier version of this
    // filter asked for "/src/repositories/" with a leading slash, matched
    // nothing, and the assertion above passed over an empty population — which
    // is what the non-vacuity case below exists to catch, and did.
    if (!inLayer(file, "repositories")) continue;
    const source = withoutComments(readSource(file));
    for (const m of source.matchAll(/export (?:async )?function (\w+)\s*\(([^)]*)\)/gs)) {
      out.push({ file, name: m[1]!, params: m[2]! });
    }
  }
  return out;
}

const NARROWING = /\b(orgScope|organizationId)\b/;
const OPTIONAL = /\b(orgScope|organizationId)\?\s*:/;

/**
 * The record-visibility axis, held to the same rule (#867, W2.10).
 *
 * `Entry.visibleToRoleIds` restricts a row to holders of those roles, and
 * `visibility.ts`'s own header says what a missed channel costs: "the forgotten
 * channel is the vulnerability". `viewer` was OPTIONAL on both entry resolvers,
 * so omitting it was the default — and **37 of the 38 call sites omitted it**.
 * Six admin write channels resolved any entry in the instance by id, DELETE
 * among them, and applied a visibility rule they never consulted.
 *
 * Same rule, same reason, different column: a narrowing parameter is required
 * or it is not a narrowing. A caller with no operator behind it says so —
 * `PUBLIC_VIEWER` for the public surface, `systemAccessFor()` for a worker —
 * which is a decision somebody wrote rather than a field somebody left out.
 */
const VIEWER = /\bviewer\b/;
const VIEWER_OPTIONAL = /\bviewer\?\s*:/;
/** `access: {...} = {}` — the whole bag defaulted, which defaults every field in it. */
const DEFAULTED_BAG = /=\s*\{\s*\}/;

describe("a narrowing parameter is required, or it is not a narrowing", () => {
  it("no exported repository accessor makes its organisation axis optional", () => {
    const offenders = repositoryFunctions()
      .filter((fn) => NARROWING.test(fn.params))
      .filter((fn) => OPTIONAL.test(fn.params) || DEFAULTED_BAG.test(fn.params))
      .map((fn) => `${fn.file} → ${fn.name}`);

    expect(
      offenders,
      "an accessor whose organisation narrowing can be omitted. Make it required: a caller " +
        "that does not think about the axis must not be given a silent answer for it (#1025).",
    ).toEqual([]);
  });

  it("no exported repository accessor makes its VISIBILITY axis optional (#867)", () => {
    const offenders = repositoryFunctions()
      .filter((fn) => VIEWER.test(fn.params))
      .filter((fn) => VIEWER_OPTIONAL.test(fn.params) || DEFAULTED_BAG.test(fn.params))
      .map((fn) => `${fn.file} → ${fn.name}`);

    expect(
      offenders,
      "an accessor whose record-visibility narrowing can be omitted. Make it required: 37 of 38 " +
        "call sites omitted it while it was optional, which is what #867 measured.",
    ).toEqual([]);
  });

  it("no controller hands out the SYSTEM viewer (#867)", () => {
    // A required parameter needs an honest answer for callers with no operator
    // behind them, and `SYSTEM_VIEWER` is that answer — named once, so a
    // "sees everything" flag cannot be reinvented per call site.
    //
    // A REQUEST has an operator behind it by definition. A controller reaching
    // for the system viewer is a controller deciding the caller sees
    // everything, which is the narrowing deleted rather than applied.
    const offenders = sourceFiles()
      .filter((file) => inLayer(file, "controllers"))
      .filter((file) => /\bSYSTEM_VIEWER\b/.test(withoutComments(readSource(file))));

    expect(
      offenders,
      "a controller must resolve its viewer from `request.adminUser` (`viewerForAdmin` / " +
        "`adminAccess`) or state `PUBLIC_VIEWER`. The system viewer is for reads with no " +
        "operator behind them.",
    ).toEqual([]);
  });

  it("is looking at a population that exists", () => {
    // Non-vacuity, and it has a measured floor rather than `> 0`: the seven
    // accessors #1025 counted as already taking a required scope, plus the ones
    // this wave converted. A refactor that renames the axis would empty the
    // population and leave the assertion above passing over nothing.
    const withAxis = repositoryFunctions().filter((fn) => NARROWING.test(fn.params));
    expect(withAxis.length).toBeGreaterThanOrEqual(7);

    // The visibility axis has exactly one home — the two `Entry` resolvers —
    // and a floor of one says so without pinning a number that a third
    // accessor would break for the wrong reason.
    const withViewer = repositoryFunctions().filter((fn) => VIEWER.test(fn.params));
    expect(withViewer.length).toBeGreaterThanOrEqual(1);
  });
});
