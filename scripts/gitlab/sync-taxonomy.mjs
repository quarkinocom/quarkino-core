/**
 * @file scripts/gitlab/sync-taxonomy.mjs
 * @description Applies `taxonomy.json` (labels + milestones) to the GitLab project.
 *
 * Idempotent: an existing label or milestone is updated in place rather than duplicated,
 * so the file stays the single source of truth and the script can be re-run after every
 * edit. Nothing is ever deleted — removing an entry from the JSON leaves the label alone,
 * because deleting a label would silently strip it from every issue that carries it.
 *
 * Usage:  node scripts/gitlab/sync-taxonomy.mjs [--dry-run]
 */

import { readFileSync } from "fs";
import { canonicalLabels, nearestLabel, unknownProjectLabels } from "./labels.mjs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { api, apiAll, pause, project } from "./gl.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const taxonomy = JSON.parse(readFileSync(join(here, "taxonomy.json"), "utf8"));
const DRY = process.argv.includes("--dry-run");
const CHECK = process.argv.includes("--check");

const say = (verb, what) => console.log(`${DRY ? "[dry] " : ""}${verb.padEnd(8)} ${what}`);

/**
 * The drift half of #752 — what the PROJECT holds that this file does not
 * declare.
 *
 * `assertKnownLabels` refuses a stray at the point of use, and cannot see one
 * minted by a bare `glab issue create`, which is how the real ones were made.
 * This is the other direction, and it needs the network — so it is a mode of
 * this script rather than a gate command.
 *
 * It reports rather than deletes. Deleting a label strips it silently from
 * every issue carrying it, and some of these turn out to be labels somebody
 * meant: the choice between adopting one into `taxonomy.json` and relabelling
 * its issues is a vocabulary decision, not a tidy-up.
 */
async function checkDrift() {
  const names = (await apiAll(project("labels"))).map((label) => label.name);
  const stray = unknownProjectLabels(names);
  console.log(
    `project has ${names.length} labels; taxonomy.json declares ${canonicalLabels().length}`,
  );
  if (stray.length === 0) {
    console.log("no drift — every label on the project is declared.");
    return true;
  }
  console.log(`\n${stray.length} label(s) on the project and NOT in taxonomy.json:`);
  for (const name of stray) {
    const guess = nearestLabel(name);
    console.log(`  ${name}${guess ? `   (near ${guess})` : ""}`);
  }
  console.log(
    "\nEach is either a label worth having — add it to taxonomy.json and re-sync — or a stray " +
      "whose issues should be relabelled before somebody deletes it. Do not delete one to tidy " +
      "up: that strips it from every issue carrying it, silently.",
  );
  return false;
}

async function syncLabels() {
  const existing = new Map((await apiAll(project("labels"))).map((l) => [l.name, l]));
  let created = 0;
  let updated = 0;
  for (const label of taxonomy.labels) {
    const found = existing.get(label.name);
    if (!found) {
      say("create", `label ${label.name}`);
      if (!DRY) {
        await api("POST", project("labels"), label);
        await pause();
      }
      created += 1;
    } else if (
      found.color.toLowerCase() !== label.color.toLowerCase() ||
      found.description !== label.description
    ) {
      say("update", `label ${label.name}`);
      if (!DRY) {
        await api("PUT", project(`labels/${encodeURIComponent(label.name)}`), {
          new_name: label.name,
          color: label.color,
          description: label.description,
        });
        await pause();
      }
      updated += 1;
    }
  }
  console.log(
    `labels: ${created} created, ${updated} updated, ${taxonomy.labels.length - created - updated} unchanged`,
  );
}

/** The milestone description carries its status, its MRs and its breakdown doc. */
function milestoneDescription(m) {
  const lines = [];
  if (m.summary) lines.push(m.summary);
  if (m.doc) lines.push(`Breakdown: \`docs/milestones/${m.doc}\``);
  if (m.mr?.length) lines.push(`Delivered by ${m.mr.map((iid) => `!${iid}`).join(", ")}`);
  else lines.push("Not started.");
  return lines.join(" · ");
}

async function syncMilestones() {
  const existing = new Map((await apiAll(project("milestones"))).map((m) => [m.title, m]));
  let created = 0;
  let updated = 0;
  for (const m of taxonomy.milestones) {
    // GitLab refuses a start date that is not strictly before the due date. Several
    // milestones opened and merged on the same day, and that is the truth worth keeping —
    // so the due date (the merge) stays and the start is simply omitted.
    const sameDay = m.start && m.due && m.start === m.due;
    const payload = {
      title: m.title,
      description: milestoneDescription(m),
      ...(m.start && !sameDay ? { start_date: m.start } : {}),
      ...(m.due ? { due_date: m.due } : {}),
    };
    const found = existing.get(m.title);
    if (!found) {
      say("create", `milestone ${m.title}`);
      if (!DRY) {
        await api("POST", project("milestones"), payload);
        await pause();
      }
      created += 1;
    } else if (found.description !== payload.description || found.due_date !== (m.due ?? null)) {
      say("update", `milestone ${m.title}`);
      if (!DRY) {
        await api("PUT", project(`milestones/${found.id}`), payload);
        await pause();
      }
      updated += 1;
    }
  }
  console.log(
    `milestones: ${created} created, ${updated} updated, ${taxonomy.milestones.length - created - updated} unchanged`,
  );
}

if (CHECK) {
  process.exit((await checkDrift()) ? 0 : 1);
}

await syncLabels();
await syncMilestones();
