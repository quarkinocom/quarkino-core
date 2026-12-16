/**
 * @file scripts/gitlab/create-issues.mjs
 * @description Creates the epic, task and candidate-idea issues for one milestone from its
 * breakdown document.
 *
 * The breakdown is the source; this only reshapes it, so an issue body and the document
 * cannot disagree. Re-running is safe: an issue whose TASK ID already exists in the project
 * is skipped (or, with --update, its title and body are rewritten), never duplicated —
 * matched by the id rather than the title since #802, because a title is prose and a task
 * renamed in its document used to read as a task with no issue and mint a second one.
 *
 * Usage:
 *   node scripts/gitlab/create-issues.mjs --m M30 [--dry-run] [--update] [--backfill]
 *
 *   --backfill  marks the issues as historical (`backfilled` label, `status::done` on
 *               tasks) instead of `status::backlog`. Used only for the archive of work
 *               that shipped before the tracker existed.
 */

import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { api, apiAll, pause, project } from "./gl.mjs";
import { effortLabel, lintTask, parseBreakdown, personasFrom } from "./parse-breakdown.mjs";
import { indexByKey, matchIssue, titleKey } from "./issue-identity.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");
const taxonomy = JSON.parse(readFileSync(join(here, "taxonomy.json"), "utf8"));
const { assertKnownLabels } = await import("./labels.mjs");

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const DRY = process.argv.includes("--dry-run");
const BACKFILL = process.argv.includes("--backfill");
const UPDATE = process.argv.includes("--update");
const key = arg("--m");
if (!key) throw new Error("pass --m M<x> (e.g. --m M30)");

const meta = taxonomy.milestones.find((m) => m.title.startsWith(`${key} —`));
if (!meta) throw new Error(`no milestone in taxonomy.json starting with "${key} —"`);
if (!meta.doc) throw new Error(`${key} has no breakdown document yet`);

// This backend groups work by milestone, not by an infra phase — the label set is the
// milestone's declared areas.
const base = (meta.areas ?? []).map((a) => `area::${a}`);
const doc = parseBreakdown(join(repo, "docs", "milestones", meta.doc));

// ---------------------------------------------------------------------------
// Bodies
// ---------------------------------------------------------------------------

const capitalize = (text) => (text ? text[0].toUpperCase() + text.slice(1) : text);
const tick = (text) => (BACKFILL ? text.replace(/^(\s*)- \[ \]/gm, "$1- [x]") : text);
const section = (heading, value) =>
  value ? `## ${heading}\n\n${tick(capitalize(value))}\n\n` : "";

function taskBody(task) {
  const f = task.fields;
  const docLink = `docs/milestones/${meta.doc}`;
  let body = `> **Milestone:** ${meta.title} · **Breakdown:** [\`${docLink}\`](../blob/main/${docLink})\n`;
  if (task.deps && task.deps !== "none") body += `> **Depends on:** ${task.deps}\n`;
  body += "\n";
  body += section("Goal", f["Goal / why"]);
  if (f.Refs) body += `**Refs:** ${f.Refs}\n\n`;
  if (f.Personas) body += `**Personas:** ${f.Personas}\n\n`;
  body += section("Current state", f["Current state"]);
  body += section("Target state", f["Target state"]);
  body += section("Affected files (likely)", f["Affected files (likely)"]);
  body += section("Sub-tasks", f["Sub-tasks"]);
  body += section("Acceptance Criteria", f["Acceptance Criteria (AC)"]);
  body += section("Definition of Done", f["Definition of Done (DoD)"]);
  body += section("Test notes", f["Test notes"]);
  body += section("Risks / edge cases", f["Risks / edge cases"]);
  return body.trimEnd();
}

function epicBody(taskRefs) {
  const docLink = `docs/milestones/${meta.doc}`;
  let body = `> **Milestone:** ${meta.title} · **Breakdown:** [\`${docLink}\`](../blob/main/${docLink})\n`;
  body += meta.mr?.length
    ? `> **Delivered by:** ${meta.mr.map((i) => `!${i}`).join(", ")}\n\n`
    : "> **Not started.**\n\n";
  body += `${doc.preamble}\n\n`;
  body += `## Tasks\n\n${taskRefs
    .map((r) => `- [${r.done ? "x" : " "}] #${r.iid} — ${r.id} ${r.title}`)
    .join("\n")}\n`;
  return body;
}

function ideaBody(idea) {
  const docLink = `docs/milestones/${meta.doc}`;
  const lines = [
    `> **Raised during:** ${meta.title} · **Breakdown:** [\`${docLink}\`](../blob/main/${docLink})`,
    "",
    "## The idea",
    "",
    idea.body || idea.title,
    "",
    "## Decision",
    "",
  ];
  if (idea.promotedTo) {
    lines.push(`- [x] **Approved and delivered** as **${idea.promotedTo}** in ${meta.title}.`);
  } else {
    lines.push(
      "- [ ] Approved into a milestone — target:",
      "- [ ] Deferred — revisit after:",
      "- [ ] Declined — reason:",
    );
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

const allIssues = await apiAll(project("issues?scope=all"));
const existing = new Map(allIssues.map((i) => [i.title, i]));
const existingByKey = indexByKey(allIssues);

const milestones = await apiAll(project("milestones"));
const milestoneId = milestones.find((m) => m.title === meta.title)?.id;
if (!milestoneId && !DRY)
  throw new Error(`milestone "${meta.title}" not on GitLab — run sync-taxonomy.mjs first`);

async function ensureIssue({ title, description, labels }) {
  // Before the write, because GitLab mints an unknown label silently and
  // nothing deletes one (#752). A refusal here is the only moment somebody can
  // still act on it.
  assertKnownLabels(labels);
  const { issue: found, ambiguous } = matchIssue(existingByKey, existing, title);
  if (ambiguous) {
    throw new Error(
      `"${title}" matches ${ambiguous.length} issues by its id — ` +
        `${ambiguous.map((i) => `#${i.iid} [${i.state}] ${i.title}`).join("; ")}. ` +
        "Refusing to pick one: retitle the duplicate so it no longer claims the id.",
    );
  }
  if (found) {
    const retitled = found.title !== title;
    if (!UPDATE) {
      console.log(
        `skip     #${found.iid} ${title}` +
          (retitled ? `\n         (titled "${found.title}" — --update renames it)` : ""),
      );
      return found;
    }
    console.log(`${DRY ? "[dry] " : ""}update   #${found.iid} ${title}`);
    if (!DRY) {
      await api("PUT", project(`issues/${found.iid}`), {
        description,
        ...(retitled ? { title } : {}),
      });
      await pause();
    }
    return found;
  }
  console.log(`${DRY ? "[dry] " : ""}create   ${title}`);
  if (DRY) return { iid: 0, title };
  const issue = await api("POST", project("issues"), {
    title,
    description,
    labels: labels.join(","),
    milestone_id: milestoneId,
  });
  existing.set(title, issue);
  // Keyed too, so a document naming one id twice is refused on the second
  // pass rather than minting two issues in one run.
  const key = titleKey(title);
  if (key) existingByKey.set(key, [...(existingByKey.get(key) ?? []), issue]);
  await pause();
  return issue;
}

// Tasks first, so the epic can list their real numbers.
const created = [];
for (const task of doc.tasks) {
  const problems = lintTask(task);
  if (problems.length) console.warn(`  ⚠ ${task.id}: ${problems.join("; ")}`);
  const personaText = `${task.fields.Personas ?? ""} ${task.fields.Refs ?? ""}`;
  const labels = [
    "type::task",
    BACKFILL ? "status::done" : "status::backlog",
    ...base,
    ...(effortLabel(task.effort) ? [`effort::${effortLabel(task.effort)}`] : []),
    ...personasFrom(personaText).map((p) => `persona::${p}`),
    ...(BACKFILL ? ["backfilled"] : []),
  ];
  const issue = await ensureIssue({
    title: `${task.id} — ${task.title}`,
    description: taskBody(task),
    labels,
  });
  created.push({
    iid: issue.iid,
    id: task.id,
    title: task.title,
    done: BACKFILL && issue.state !== "opened",
  });
}

for (const idea of doc.ideas) {
  const target = idea.promotedTo && doc.tasks.find((t) => t.id === idea.promotedTo);
  const title = target ? `${idea.id} — ${target.title}` : `${idea.id} — ${idea.title}`;
  const issue = await ensureIssue({
    title,
    description: ideaBody(idea),
    labels: [
      "type::idea",
      idea.promotedTo ? "status::done" : "status::backlog",
      ...base,
      ...(BACKFILL ? ["backfilled"] : []),
    ],
  });
  if (!DRY && idea.promotedTo && issue.iid && issue.state !== "closed") {
    await api("PUT", project(`issues/${issue.iid}`), { state_event: "close" });
    await pause();
  }
}

// The epic last: its checklist needs the task numbers.
const epic = await ensureIssue({
  title: meta.title,
  description: epicBody(created),
  labels: [
    "type::epic",
    BACKFILL ? "status::done" : "status::backlog",
    ...base,
    ...(BACKFILL ? ["backfilled"] : []),
  ],
});
if (!DRY && epic.iid) {
  await api("PUT", project(`issues/${epic.iid}`), { description: epicBody(created) });
}

console.log(`\n${key}: ${created.length} tasks, ${doc.ideas.length} ideas, epic #${epic.iid}`);
