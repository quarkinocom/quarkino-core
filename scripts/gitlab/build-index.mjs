/**
 * @file scripts/gitlab/build-index.mjs
 * @description Regenerates `docs/ISSUES.md` from the live tracker, and
 * `docs/issue-criteria.json` — each task issue's acceptance criteria as a count
 * and a digest (#880).
 *
 * The tracker holds the state; this file is the copy the MCP knowledge server and anyone
 * reading the repo offline can use. It is generated, never hand-edited — if the two
 * disagree, re-run this.
 *
 * Usage:  node scripts/gitlab/build-index.mjs
 *         node scripts/gitlab/build-index.mjs --check
 *
 * ## Two properties this file owes, and why (#126)
 *
 * **It writes Prettier-clean markdown.** It did not, so `npm run format:check`
 * failed on a freshly generated index unless somebody remembered to run
 * `npx prettier --write docs/ISSUES.md` afterwards. That bit twice — once
 * pushing an unformatted index straight to `main` — and a step that depends on
 * memory is a step that fails. The output goes through the Prettier API here
 * rather than through a shell command a human has to remember, so the file is
 * clean BY CONSTRUCTION.
 *
 * **It is deterministic.** Two runs with no intervening tracker change produce
 * byte-identical output, which is why the "last generated" date this header
 * used to carry is gone: a generated file whose bytes change without its inputs
 * changing cannot be checked for staleness, and the date is already in the
 * commit that wrote it.
 *
 * `--check` is a FORMATTING check and says so. It does not ask whether the
 * index is current — that needs the tracker, and a CI job that fails because
 * GitLab was unreachable is a job somebody switches off.
 */

import { readFileSync, writeFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import prettier from "prettier";
const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const target = join(repo, "docs", "ISSUES.md");

/** The repo's own Prettier settings for this file, so nothing here can disagree with `format:check`. */
const rules = async () => ({ ...(await prettier.resolveConfig(target)), filepath: target });

const HEADER =
  "> **Generated** by `node scripts/gitlab/build-index.mjs` from the GitLab tracker on";

if (process.argv.includes("--check")) {
  // A FORMATTING check, deliberately, and it says so in what it prints. The
  // staleness question — "does this match the tracker?" — cannot be answered
  // without the network, and a CI job that goes red when GitLab is unreachable
  // is a CI job somebody disables. What this catches is the thing that actually
  // bit: an index committed in a shape Prettier wants to rewrite, which
  // surfaces as a red `format:check` in a merge request that never touched it.
  const current = readFileSync(target, "utf8");
  const problems = [];
  if (!(await prettier.check(current, await rules())))
    problems.push("docs/ISSUES.md is not Prettier-clean");
  if (!current.includes(HEADER))
    problems.push("docs/ISSUES.md has lost its generated header — was it hand-written?");
  if (/Last generated:/.test(current))
    problems.push(
      "docs/ISSUES.md carries a `Last generated:` date. It was removed so two runs over an " +
        "unchanged tracker produce identical bytes; regenerate with a current checkout.",
    );

  if (problems.length > 0) {
    console.error(problems.map((p) => `  - ${p}`).join("\n"));
    console.error("\nRegenerate it with: npm run gen:index");
    process.exit(1);
  }
  console.log("docs/ISSUES.md: Prettier-clean and generated-shaped (formatting only, no network)");
  process.exit(0);
}

const { apiAll, project } = await import("./gl.mjs");
const { titleKey } = await import("./issue-identity.mjs");
const { criteriaDigest, criteriaOf } = await import("./criteria.mjs");

const issues = await apiAll(project("issues?scope=all"));
// Newest milestone first — the order the API happened to return and the order
// the document has always had, made EXPLICIT rather than inherited. AC5 is
// about the bytes not moving on their own; it is not a licence to reorder a
// document 700 issues long in a merge request about formatting.
const milestones = (await apiAll(project("milestones"))).sort((a, b) => b.id - a.id);

const typeOf = (i) => i.labels.find((l) => l.startsWith("type::"))?.slice(6) ?? "other";
const order = { epic: 0, task: 1, idea: 2, bug: 3, spike: 4, chore: 5, docs: 6, other: 7 };
const mark = (i) => (i.state === "closed" ? "x" : " ");

const byMilestone = new Map(milestones.map((m) => [m.title, []]));
const unassigned = [];
for (const issue of issues) {
  const bucket = issue.milestone ? byMilestone.get(issue.milestone.title) : undefined;
  (bucket ?? unassigned).push(issue);
}

const lines = [
  "# Issue index",
  "",
  HEADER,
  "> the company's project `quarkino/themes/quarkino-core`. Do not hand-edit — the",
  "> tracker is the state and this is its readable mirror.",
  "",
  `**${issues.length} issues** across **${milestones.length} milestones**` +
    ` · ${issues.filter((i) => i.state === "closed").length} closed` +
    ` · ${issues.filter((i) => i.state !== "closed").length} open`,
  "",
  "Conventions, labels and the lifecycle: `.claude/skills/issue-tracking/SKILL.md`.",
  "",
];

for (const m of milestones) {
  const bucket = (byMilestone.get(m.title) ?? []).sort(
    (a, b) =>
      order[typeOf(a)] - order[typeOf(b)] ||
      a.title.localeCompare(b.title, "en", { numeric: true }),
  );
  if (!bucket.length) continue;
  const done = bucket.filter((i) => i.state === "closed").length;
  lines.push(`## ${m.title}`, "");
  lines.push(
    `${done}/${bucket.length} closed${m.due_date ? ` · due ${m.due_date}` : ""}` +
      `${m.description ? ` · ${m.description}` : ""}`,
    "",
  );
  for (const issue of bucket) {
    lines.push(`- [${mark(issue)}] **#${issue.iid}** \`${typeOf(issue)}\` ${issue.title}`);
  }
  lines.push("");
}

if (unassigned.length) {
  lines.push("## No milestone", "");
  // Sorted by the same comparator as a milestone's bucket, rather than left in
  // whatever order the API paged them back — an index whose bytes depend on the
  // server's iteration order cannot be checked for anything (AC5).
  unassigned.sort(
    (a, b) =>
      order[typeOf(a)] - order[typeOf(b)] ||
      a.title.localeCompare(b.title, "en", { numeric: true }),
  );
  for (const issue of unassigned)
    lines.push(`- [${mark(issue)}] **#${issue.iid}** \`${typeOf(issue)}\` ${issue.title}`);
  lines.push("");
}

// Through the Prettier API rather than a shell step somebody has to remember,
// which is the whole of #126: the file is clean by construction.
writeFileSync(target, await prettier.format(`${lines.join("\n")}\n`, await rules()));
console.log(`docs/ISSUES.md: ${issues.length} issues, ${milestones.length} milestones`);

// The second mirror (#880): each task issue's acceptance criteria, as a count
// and a digest, so `milestone-tracker-parity.test.ts` can tell in the gate —
// offline — that an issue still carries its document's criteria. A document
// is briefed after its issues are generated, the briefing appends criteria,
// and 69 issues had fallen behind before anything compared the two. Keyed by
// task id through `titleKey`, so "T42.1a follow-up — …" is not T42.1a.
const criteriaTarget = join(repo, "docs", "issue-criteria.json");
const criteria = {};
for (const issue of [...issues].sort((a, b) => a.iid - b.iid)) {
  const key = titleKey(issue.title);
  if (!key || !/^T/.test(key) || criteria[key]) continue;
  const items = criteriaOf(issue.description);
  criteria[key] = { iid: issue.iid, count: items?.length ?? 0, digest: criteriaDigest(items) };
}
writeFileSync(
  criteriaTarget,
  await prettier.format(JSON.stringify(criteria), {
    ...(await prettier.resolveConfig(criteriaTarget)),
    filepath: criteriaTarget,
  }),
);
console.log(`docs/issue-criteria.json: ${Object.keys(criteria).length} task issues`);
