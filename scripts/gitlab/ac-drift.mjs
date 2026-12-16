#!/usr/bin/env node
/**
 * Compare every milestone issue's acceptance criteria against the breakdown
 * document they were generated from (#880).
 *
 *   node scripts/gitlab/ac-drift.mjs M30
 *   node scripts/gitlab/ac-drift.mjs --all [--verbose] [--fix]
 *
 * `--fix` rewrites the criteria SECTION of each drifted issue from the
 * document — and inserts one where the issue has none — and nothing else on
 * the issue, so a hand-written note or a restored goal survives. Afterwards,
 * `node scripts/gitlab/build-index.mjs` regenerates `docs/issue-criteria.json`,
 * the mirror the gate compares with the documents offline.
 *
 * ## Why this exists
 *
 * The generator wrote a SHORT acceptance-criteria list onto seven M30 issues.
 * Six were a clean tail drop — the issue's criteria were a byte-identical
 * prefix of the document's, and a trailing chunk was simply never written. One
 * had the right count and the wrong content, because the document was revised
 * afterwards and the issue was never regenerated. Twenty-four criteria existed
 * in the breakdown and not on the issue a lane reads.
 *
 * 🔴 **It is invisible from inside a lane.** A session is told to read its
 * issue in full, and every Definition of Done says "every acceptance criterion
 * ABOVE verified by a named test". Where *above* is short, the lane ships and
 * ticks the DoD **honestly**, and nothing reports anything. There is no signal
 * available to the lane at all. It was found because one sentence said "three"
 * over a list of four.
 *
 * It rhymes with #699 — GitLab dropping the tail of a `Closes` list on the way
 * OUT. This is a tail dropped on the way IN, from a different mechanism.
 * Second instance in this project of *the end of a generated list is where
 * things go missing, silently, and the artefact still reads as complete*. Both
 * were found by comparing two sources, which is the argument for a check
 * rather than for reading more carefully.
 *
 * ## What the re-measure found (2026-09-21)
 *
 * Not a generator defect. Across every milestone with a breakdown, 59 issues
 * had drifted and 7 carried no criteria section at all — and the generator
 * parses every numbered criterion of all 389 tasks today. What happened is
 * simpler: a document is BRIEFED after its issues are generated, the briefing
 * appends criteria, and nothing refreshed the issue. T38.6a had five criteria
 * the minute its issue was created and nine a week later, in the commit that
 * briefed M38 for a parallel session. The generated copy is correct at birth
 * and stale from the first edit — which is why the fix is a mirror the gate
 * checks, not a better generator.
 *
 * ## Two rules this script obeys, and why
 *
 * **Compare CONTENT, not counts.** A count check passes the revised-document
 * case, which had four against four and different text.
 *
 * **Report what it could not parse.** The first attempt at this comparison
 * matched the document's `**Acceptance Criteria (AC):**` heading and not the
 * issue's `## Acceptance Criteria`, so every issue was skipped and it printed
 * a confident `0 mismatched`. A census is a measurement, and a parser that
 * silently under-reports looks exactly like a clean result — so `unparsed` is
 * printed on every run, and a non-zero value is a defect in this script rather
 * than a clean bill for the milestone.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { criteriaOf, sectionsOf } from "./criteria.mjs";
import { titleKey } from "./issue-identity.mjs";
import { parseBreakdown } from "./parse-breakdown.mjs";

const verbose = process.argv.includes("--verbose");
const fix = process.argv.includes("--fix");
const all = process.argv.includes("--all");
const only = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
if (!all && !only) {
  console.error("usage: node scripts/gitlab/ac-drift.mjs <M30 | --all> [--verbose] [--fix]");
  process.exit(2);
}

const DOCS = "docs/milestones";
const taxonomy = JSON.parse(readFileSync("scripts/gitlab/taxonomy.json", "utf8"));
const documents = taxonomy.milestones
  .filter((milestone) => milestone.doc)
  .map((milestone) => ({
    key: milestone.title.split(" ")[0],
    title: milestone.title,
    doc: milestone.doc,
  }))
  .filter((milestone) => all || milestone.key === only);
if (documents.length === 0) {
  console.error(`no milestone "${only}" with a breakdown in scripts/gitlab/taxonomy.json`);
  process.exit(2);
}

function api(path, method = "GET", fields = {}) {
  const args = ["api", path];
  if (method !== "GET") args.push("-X", method);
  for (const [key, value] of Object.entries(fields)) args.push("-f", `${key}=${value}`);
  return JSON.parse(execFileSync("glab", args, { encoding: "utf8", maxBuffer: 64e6 }));
}

/**
 * The issue's description with its criteria section replaced by the document's
 * — or inserted before the Definition of Done when it has none. Nothing else
 * on the issue is touched.
 */
function withCriteria(description, docField, docPath, found) {
  const note =
    `> Synced from \`${docPath}\` on ${new Date().toISOString().slice(0, 10)} (#880). ` +
    (found
      ? "The document's criteria had moved on since this issue was generated."
      : "This issue was generated without its criteria section.");
  const section = `## Acceptance Criteria\n\n${docField}\n\n${note}\n\n`;
  const start = description.search(/^## Acceptance Criteria/m);
  if (start >= 0) {
    const rest = description.slice(start + 1);
    const next = rest.search(/^## /m);
    const end = next >= 0 ? start + 1 + next : description.length;
    return description.slice(0, start) + section + description.slice(end);
  }
  const dod = description.search(/^## Definition of Done/m);
  if (dod >= 0) return description.slice(0, dod) + section + description.slice(dod);
  return `${description.trimEnd()}\n\n${section}`.trimEnd();
}

let failed = false;
for (const milestone of documents) {
  const docPath = join(DOCS, milestone.doc);
  const sections = sectionsOf(readFileSync(docPath, "utf8"));
  const fields = new Map(parseBreakdown(docPath).tasks.map((t) => [t.id, t.fields]));

  // 🔴 The `milestone` filter matches the FULL title, not the prefix a person
  // types. Passing "M30" returns an empty list and every count below is then a
  // confident zero — the same shape this script exists to catch, one layer up.
  const issues = [];
  for (let page = 1; page <= 5; page += 1) {
    const batch = api(
      `projects/689/issues?milestone=${encodeURIComponent(milestone.title)}&per_page=100&page=${page}`,
    );
    if (batch.length === 0) break;
    issues.push(...batch);
  }

  let compared = 0;
  let unparsedDoc = 0;
  const missing = [];
  const drifted = [];
  for (const issue of issues) {
    // By task identity, not by prefix: "T42.1a follow-up — …" is another issue.
    const id = titleKey(issue.title);
    if (!id || !sections.has(id)) continue;
    const fromDoc = criteriaOf(sections.get(id));
    if (!fromDoc) {
      unparsedDoc += 1;
      continue;
    }
    const fromIssue = criteriaOf(issue.description);
    if (!fromIssue) {
      missing.push({ issue, id });
      continue;
    }
    compared += 1;
    if (fromDoc.length === fromIssue.length && fromDoc.every((v, i) => v === fromIssue[i]))
      continue;
    const isPrefix = fromIssue.every((v, i) => v === fromDoc[i]);
    drifted.push({ issue, id, doc: fromDoc.length, has: fromIssue.length, isPrefix });
  }

  console.log(
    `${milestone.key}: compared ${compared} · no criteria section ${missing.length} · ` +
      `unparsed document ${unparsedDoc} · drifted ${drifted.length}`,
  );
  for (const d of drifted.sort((a, b) => a.issue.iid - b.issue.iid)) {
    const kind = d.isPrefix ? "tail dropped" : "CONTENT DIVERGES";
    const lost = d.doc - d.has;
    console.log(
      `  ✖ #${d.issue.iid} ${d.id.padEnd(9)} doc ${String(d.doc).padStart(2)} · issue ` +
        `${String(d.has).padStart(2)} · ${lost > 0 ? `${lost} missing` : "same count"} · ${kind}`,
    );
  }
  for (const m of missing) {
    console.log(`  ✖ #${m.issue.iid} ${m.id.padEnd(9)} has no criteria section at all`);
  }
  if (unparsedDoc > 0) {
    console.log("  ⚠ an unparsed DOCUMENT section is a defect in this script, not a clean bill.");
    failed = true;
  }
  // A run that compared nothing is not a pass. Every other zero in this script
  // is a claim about the milestone; this one is a claim about the script.
  if (compared === 0 && missing.length === 0) {
    console.error(`  compared 0 issues — the filter or the parser is broken, not ${milestone.key}`);
    failed = true;
  }
  if (drifted.length + missing.length > 0 && !fix) failed = true;

  if (fix) {
    for (const { issue, id } of [...drifted, ...missing]) {
      const field = fields.get(id)?.["Acceptance Criteria (AC)"];
      if (!field) continue;
      const found = drifted.some((d) => d.issue.iid === issue.iid);
      api(`projects/689/issues/${issue.iid}`, "PUT", {
        description: withCriteria(issue.description ?? "", field, docPath, found),
      });
      if (verbose) console.log(`  ✔ #${issue.iid} ${id} synced`);
    }
    if (drifted.length + missing.length > 0) {
      console.log(`  synced ${drifted.length + missing.length} — re-run without --fix to confirm`);
    }
  }
}
process.exit(failed ? 1 : 0);
