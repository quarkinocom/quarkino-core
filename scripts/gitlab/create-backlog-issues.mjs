/**
 * @file scripts/gitlab/create-backlog-issues.mjs
 * @description Creates ad-hoc issues (ideas, chores, bugs, spikes) that do NOT come from a
 * milestone breakdown — the loose backlog, tech-debt and out-of-scope items captured in
 * `backlog-issues.json`.
 *
 * Task issues come from a breakdown via create-issues.mjs; this is for everything else.
 * Idempotent: an issue whose title already exists is skipped (or, with --update, its body
 * and labels are rewritten), never duplicated.
 *
 * Usage:  node scripts/gitlab/create-backlog-issues.mjs [--dry-run] [--update]
 */

import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { api, apiAll, pause, project } from "./gl.mjs";
import { assertKnownLabels } from "./labels.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const items = JSON.parse(readFileSync(join(here, "backlog-issues.json"), "utf8"));
const DRY = process.argv.includes("--dry-run");
const UPDATE = process.argv.includes("--update");

const existing = new Map((await apiAll(project("issues?scope=all"))).map((i) => [i.title, i]));
const milestones = await apiAll(project("milestones"));
const milestoneId = (title) => (title ? milestones.find((m) => m.title === title)?.id : undefined);

function labelsFor(item) {
  return [
    `type::${item.type}`,
    `status::${item.status ?? "backlog"}`,
    ...(item.areas ?? []).map((a) => `area::${a}`),
    ...(item.effort ? [`effort::${item.effort}`] : []),
    ...(item.priority ? [`priority::${item.priority}`] : []),
    ...(item.personas ?? []).map((p) => `persona::${p}`),
    ...(item.flags ?? []),
  ];
}

let created = 0;
let skipped = 0;
for (const item of items) {
  const found = existing.get(item.title);
  // #752 — the taxonomy is the vocabulary, and GitLab mints anything else
  // silently and permanently.
  const labels = assertKnownLabels(labelsFor(item));
  if (found) {
    if (!UPDATE) {
      console.log(`skip     #${found.iid} ${item.title}`);
      skipped += 1;
      continue;
    }
    console.log(`${DRY ? "[dry] " : ""}update   #${found.iid} ${item.title}`);
    if (!DRY) {
      await api("PUT", project(`issues/${found.iid}`), {
        description: item.body,
        labels: labels.join(","),
        ...(item.milestone ? { milestone_id: milestoneId(item.milestone) } : {}),
      });
      await pause();
    }
    continue;
  }
  console.log(`${DRY ? "[dry] " : ""}create   ${item.title}`);
  if (!DRY) {
    await api("POST", project("issues"), {
      title: item.title,
      description: item.body,
      labels: labels.join(","),
      ...(item.milestone ? { milestone_id: milestoneId(item.milestone) } : {}),
    });
    await pause();
  }
  created += 1;
}

console.log(`\nbacklog: ${created} created, ${skipped} skipped, ${items.length} total`);
