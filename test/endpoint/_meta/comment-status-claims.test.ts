import { readFileSync } from "node:fs";
import { STATUS_CODES } from "node:http";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { routeRegistrations } from "./error-reach.js";

/**
 * A route file's COMMENTS may not name a status the file's routes do not
 * declare (#921).
 *
 * #921 is one line: `spec-forms.routes.ts` said *"Option labels may only
 * relabel existing option values (422 on parity failure)"* above four routes
 * whose service answers **400** for exactly that. Nothing failed, and nothing
 * could — a comment is not executable. The cost lands on the reader who trusts
 * it: a client author who writes a 422 branch, or a reviewer who checks the
 * declared responses, sees 422 listed and concludes the comment is right.
 *
 * The class is unbounded — every route file may grow a prose claim about a
 * status — so the repair is a rule rather than an edit.
 *
 * ## 🔴 This rule does not catch #921, and saying so is the point
 *
 * Restoring #921's sentence as a sabotage turns **nothing** here red. Those
 * routes DO declare 422 — for a disabled locale, from `assertEnabledLocale` —
 * so a comment naming 422 names a status the file really can answer. What was
 * wrong was the CONDITION it attached the status to, and no reader of prose and
 * response maps can see a condition.
 *
 * That was found by sabotage rather than by reasoning, and it is recorded here
 * rather than smoothed over, because the alternative is a guard that cites an
 * issue it cannot detect — which reads, to the next person, as coverage. What
 * this rule does catch is the larger and simpler half: a comment naming a
 * status **no route in the file declares at all**, which is a claim nothing in
 * the system supports. #921 is fixed by hand; its shape is filed as a blind
 * spot, not as a passing case.
 *
 * ## What it checks, exactly, and what it does not
 *
 * Per **file**, not per route. A section header like #921's sits above four
 * registrations and belongs to none of them; attaching it to the nearest would
 * be a guess. So the declared set is the UNION over the file's routes, which
 * under-reports on purpose: a comment on one route naming a status only its
 * neighbour declares passes here. Over-reporting would make the guard argue
 * with correct prose, and a guard that argues with correct prose gets an
 * exemption list instead of a fix.
 *
 * 🔴 **The negation clause is the part that could rot, so it is measured.** A
 * comment may name a status precisely to say the endpoint does NOT answer it —
 * *"another customer's id is a 404 rather than a 403 that would confirm it
 * exists"* — and three of those exist today. If prose like that were simply
 * excused, the escape hatch would widen one comment at a time until the rule
 * meant nothing. So the excused sites are **pinned by name**: a fourth one has
 * to be added here deliberately, where somebody reads the sentence.
 *
 * The measurement that makes this proportionate: of 78 status mentions in the
 * route files, **75 are declared**. The denial clause carries three. It is an
 * escape hatch on a rule, not a rule dressed as one.
 */
const REPO_ROOT = process.cwd();

/**
 * Prose that names a status in order to deny it.
 *
 * `would` and `unless` are here for the subjunctive — *"refusing unknown
 * properties would turn `?fbclid=…` into a 400"* describes a road not taken.
 */
const DENIAL = /\b(not|never|rather than|instead of|no longer|without|nor|would|unless|neither)\b/i;

/** How far back a denial counts. One clause, not one paragraph. */
const DENIAL_WINDOW = 70;

/**
 * The comments that name a status to deny it, pinned so the hatch cannot widen.
 *
 * Three of the four are one security idiom: an id belonging to somebody else
 * answers 404, and saying so requires naming the 403 it is not.
 *
 * 🔴 A fourth arrived one task later and is why the pin exists. W7.9 wrote
 * *"a schema with no `properties` serialises none. **Not a 500** and not right
 * either"* above the two membership DELETEs, explaining why they were left out
 * of #1042's repair — a correct sentence, denying a status, added by the author
 * of this guard without thinking about it. The ratchet caught it on the next
 * full run. That is the whole argument for pinning rather than trusting the
 * regex: the person most likely to widen an escape hatch is whoever wrote it.
 *
 * 🔴 And then it went away, three tasks later, which the ratchet also caught.
 * W7.12 repaired those two DELETEs (#895), so the sentence explaining why they
 * were postponed went with them. An entry left in this list after its comment
 * is gone is the stale half of the same decay — a pin that names nothing still
 * reads as a considered exception — so the list shrank back to three. Both
 * directions cost a red test, which is the point of asserting equality rather
 * than containment.
 */
const DENIALS: readonly string[] = [
  "src/routes/account/me-memberships.routes.ts 403",
  "src/routes/inventory/verification.routes.ts 401",
  "src/routes/order/claim.routes.ts 403",
];

const REAL_STATUS = new Set(Object.keys(STATUS_CODES));
/**
 * A three-digit 1xx–5xx token, not an issue ref (`#921`) or a decimal (`T30.176`).
 *
 * 🔴 The lookahead rejects `.` only when a DIGIT follows it. The first version
 * rejected any trailing period — and so skipped every status that ends a
 * sentence, which in prose is most of them. A sabotage adding *"…is refused
 * with a 410."* to a route file turned nothing red, and the reason was this
 * character class rather than anything about the rule.
 */
const MENTION = /(?<![#.\w])([1-5]\d\d)(?![\d%]|\.\d)/g;
const COMMENT_LINE = /^\s*(\/\/|\*|\/\*)/;
const COMMENT_MARKER = /^\s*(\/\/|\/\*\*?|\*)\s?/;

/** #921's sentence, verbatim, as the fixture both directions are measured on. */
const SENTENCE_921 =
  "Localize a spec template's group names, key labels/units, and SELECT option labels. " +
  "Option labels may only relabel existing option values (422 on parity failure); an " +
  "unknown/disabled locale is 422.";

/**
 * The statuses a comment CLAIMS that `declared` does not support.
 *
 * The rule itself, over one blob, so the fixtures above and the corpus below
 * run the same code — a fixture proving a reimplementation proves nothing.
 */
function claimsIn(blob: string, declared: Set<string>): string[] {
  const out: string[] = [];
  for (const match of blob.matchAll(MENTION)) {
    const code = match[1]!;
    if (!REAL_STATUS.has(code) || declared.has(code)) continue;
    if (DENIAL.test(blob.slice(Math.max(0, match.index - DENIAL_WINDOW), match.index))) continue;
    if (!out.includes(code)) out.push(code);
  }
  return out;
}

interface Mention {
  file: string;
  line: number;
  code: string;
  context: string;
  declared: boolean;
  denied: boolean;
}

/** Every status a comment in `file` names, with whether the file declares it. */
function mentionsIn(file: string, declared: Set<string>): Mention[] {
  const lines = readFileSync(join(REPO_ROOT, file), "utf8").split("\n");
  const out: Mention[] = [];
  let start = -1;
  let buffer: string[] = [];

  const flush = () => {
    if (start < 0) return;
    // The block as one string: a denial and the status it denies are routinely
    // split across two lines by the formatter, and a line-at-a-time reader
    // reports "rather than\na 403" as an affirmative claim.
    const blob = buffer.join(" ").replace(/\s+/g, " ");
    // `claimsIn` is the rule; this loop is the census around it, so a mention
    // classified here and a claim reported there cannot diverge.
    const claimed = new Set(claimsIn(blob, declared));
    for (const match of blob.matchAll(MENTION)) {
      const code = match[1]!;
      if (!REAL_STATUS.has(code)) continue;
      out.push({
        file,
        line: start,
        code,
        context: blob.slice(Math.max(0, match.index - 60), match.index + 40).trim(),
        declared: declared.has(code),
        denied: !declared.has(code) && !claimed.has(code),
      });
    }
    start = -1;
    buffer = [];
  };

  lines.forEach((line, index) => {
    if (COMMENT_LINE.test(line)) {
      if (start < 0) start = index + 1;
      buffer.push(line.replace(COMMENT_MARKER, ""));
    } else {
      flush();
    }
  });
  flush();
  return out;
}

describe("a route file's comments name only statuses its routes declare (#921)", () => {
  const routes = routeRegistrations(REPO_ROOT);
  const declaredByFile = new Map<string, Set<string>>();
  for (const route of routes) {
    const set = declaredByFile.get(route.file) ?? new Set<string>();
    for (const code of route.declared) set.add(code);
    declaredByFile.set(route.file, set);
  }
  const mentions = [...declaredByFile]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([file, declared]) => mentionsIn(file, declared));

  it("finds the corpus — 78 status mentions across 140 route files, measured 2026-09-18", () => {
    // Floors, because everything below is an emptiness check: a reader that
    // stopped matching comment blocks, or route files, would report a clean
    // pass over nothing at all.
    expect(declaredByFile.size, "the route reader has collapsed").toBeGreaterThanOrEqual(130);
    expect(mentions.length, "the comment reader has collapsed").toBeGreaterThanOrEqual(70);
    expect(mentions.filter((m) => m.declared).length).toBeGreaterThanOrEqual(65);
  });

  it("names no status the file's routes do not declare", () => {
    const findings = mentions.filter((m) => !m.declared && !m.denied);
    expect(
      findings.map((m) => `  ${m.file}:${m.line} — ${m.code} — …${m.context}…`),
      "A comment claiming a status no route in this file declares. Either the comment is wrong " +
        "(fix the sentence) or the declaration is missing (fix the `response` map) — and which " +
        "one it is cannot be decided from here, which is why the finding names both.",
    ).toEqual([]);
  });

  it("excuses only the comments that name a status to DENY it", () => {
    // The ratchet. Without it the denial clause is an unbounded excuse: every
    // future comment that happens to contain "not" within seventy characters
    // of a number would be waved through, and the rule would decay into a
    // regex nobody re-reads. Four today, each one a sentence somebody wrote on
    // purpose — and the fourth was added by this guard's own author in the next
    // task, which is the demonstration rather than the exception.
    // The ones the clause RESCUES — undeclared and denied. A declared status
    // that happens to sit near a "not" is excused by nothing and belongs
    // nowhere in this list; counting it here would pad the pin with fourteen
    // sites the rule never had an opinion about.
    const denied = [
      ...new Set(mentions.filter((m) => m.denied && !m.declared).map((m) => `${m.file} ${m.code}`)),
    ];
    expect(denied.sort()).toEqual([...DENIALS].sort());
  });

  it("cannot see #921's own shape, and the fixture says why", () => {
    // 🔴 The negative case, asserted so it stays a known limit rather than a
    // discovery. #921's sentence, against the statuses `spec-forms.routes.ts`
    // really declares: 422 is among them — for a disabled locale — so naming it
    // for a parity failure is a claim about a CONDITION, and this rule reads
    // statuses. A sabotage restoring that comment turns nothing red.
    const declared = new Set(["200", "400", "401", "403", "404", "409", "422"]);
    expect(claimsIn(SENTENCE_921, declared)).toEqual([]);

    // And the half it does catch: the same sentence in a file that cannot
    // answer 422 at all. Without this the test above would pass equally well
    // against a rule that reports nothing, ever.
    expect(claimsIn(SENTENCE_921, new Set(["200", "400", "401", "403", "404"]))).toEqual(["422"]);
  });

  it("finds a status no route in the file declares", () => {
    // The live corpus is clean, so the mechanism is exercised on a fixture
    // rather than left as an emptiness check with nothing behind it.
    const declared = new Set(["200", "400", "404"]);
    expect(
      claimsIn("A duplicate key is refused with a 409 naming the other row.", declared),
    ).toEqual(["409"]);
    // The denial clause, both directions, on the idiom it exists for.
    expect(
      claimsIn("another customer's id is a 404 rather than a 403 that would confirm it", declared),
    ).toEqual([]);
  });
});
