/**
 * @file scripts/gitlab/parse-breakdown.mjs
 * @description Reads a `docs/milestones/M<x>-<slug>.md` breakdown and returns its epic,
 * tasks and candidate ideas as structured data.
 *
 * The breakdown is written first and is the source of truth; this parser exists so an
 * issue body can never drift from it. It is deliberately strict about the section headers
 * the `milestone-breakdown` skill mandates — a task missing its acceptance criteria is
 * reported, not silently created half-empty.
 */

import { readFileSync } from "fs";

/**
 * `### T1.2 — Title   `effort:M` · deps: T1.1`
 * The sub-number may carry a letter, either as a suffix (`T21.3b`) or as a prefix marking a
 * parallel track (`T10.P1`).
 */
const TASK_HEADER = /^### (T\d+\.[A-Z]?\d+[a-z]?)\s+—\s+(.+?)\s*$/;
/** A candidate id. `IDEA-*` is the common case; some milestones use their own prefix. */
const CANDIDATE_ID = "(?:IDEA|BL|BUG|OQ)-[A-Za-z0-9][A-Za-z0-9.-]*";

/**
 * A candidate written as a bullet. Three shapes over time, all meaning the same thing:
 *   - **IDEA-1.1 — Title:** body        (the id and title share the bold)
 *   - **IDEA-9.1:** body                (no separate title; it opens the body)
 *   - **IDEA-18.1: Title** — body       (the title is inside the bold, after a colon)
 */
const IDEA_BULLET = new RegExp(
  `^-\\s+(\\*\\*)?(${CANDIDATE_ID})\\s*(?:[—:-]\\s*)?([^*]*?)(?:\\*\\*)?\\s*(.*)$`,
);

/** A candidate that shipped as a task, recorded inline (`IDEA-3.1 → **T3.7**`). */
const PROMOTED_TO = /(?:→|->|folded into|promoted (?:to|into))\s*\**\s*(T\d+\.[A-Z]?\d+[a-z]?)/i;

/** A candidate written as a table row. */
const IDEA_ROW = new RegExp(`^\\|\\s*\\*{0,2}(${CANDIDATE_ID})\\*{0,2}\\s*([^|]*)\\|(.+)$`);

/** A cell that names a task is a landing, whether or not it says "folded into". */
const LANDED_TASK = /\*{0,2}(T\d+\.[A-Z]?\d+[a-z]?)\*{0,2}/;

/** The first meaningful phrase of a candidate, used as its issue title. */
function candidateTitle(raw) {
  const text = String(raw)
    .replace(/\*\*/g, "")
    .replace(/^[\s—:-]+/, "")
    .trim();
  const cut = text.split(/\s+·\s+|\s+—\s+|(?<=[a-z)])\.\s/)[0].trim();
  const title = (cut || text).replace(/[.:;,]+$/, "");
  return title.length > 90 ? `${title.slice(0, 87).trimEnd()}…` : title;
}

const FIELD_ORDER = [
  "Goal / why",
  "Refs",
  "Personas",
  "Current state",
  "Target state",
  "Affected files (likely)",
  "Sub-tasks",
  "Acceptance Criteria (AC)",
  "Definition of Done (DoD)",
  "Test notes",
  "Risks / edge cases",
];

const FIELD_ALIASES = {
  Goal: "Goal / why",
  Why: "Goal / why",
  "Goal / why": "Goal / why",
  "Affected files": "Affected files (likely)",
  AC: "Acceptance Criteria (AC)",
  "Acceptance Criteria": "Acceptance Criteria (AC)",
  DoD: "Definition of Done (DoD)",
  "Definition of Done": "Definition of Done (DoD)",
  Risks: "Risks / edge cases",
  "Risks / edge": "Risks / edge cases",
  "Test notes / edge cases": "Test notes",
};

const canonicalField = (name) => (FIELD_ORDER.includes(name) ? name : FIELD_ALIASES[name]);

/** Split `Title   `effort:M` · deps: X` into its three parts. */
function splitHeader(rest) {
  const effort = rest.match(/`effort:\s*([^`]+)`/)?.[1]?.trim() ?? null;
  const deps = rest.match(/deps:\s*(.+?)\s*$/)?.[1]?.trim() ?? null;
  const title = rest
    .split("`effort:")[0]
    .replace(/\s*·\s*$/, "")
    .trim();
  return { title, effort, deps };
}

/** Collect a `**Field:** …` block: from the marker to the next marker or the task boundary. */
function fields(body) {
  const out = {};
  const lines = body.replace(/(?<!^)\s(\*\*[A-Za-z][A-Za-z /]*:\*\*)/gm, "\n$1").split("\n");
  let current = null;
  for (const line of lines) {
    const marker = line.match(/^\*\*(.+?):\*\*\s?(.*)$/);
    const field = marker && canonicalField(marker[1]);
    if (field) {
      current = field;
      out[current] = marker[2] ? [marker[2]] : [];
      continue;
    }
    if (current) out[current].push(line);
  }
  for (const key of Object.keys(out)) out[key] = out[key].join("\n").trim();
  return out;
}

/** Emoji personas → the persona label slugs (this backend's 7-hats + common extras). */
const PERSONA_BY_EMOJI = {
  "🔒": "security",
  "🌐": "api",
  "🗄️": "data",
  "🗄": "data",
  "⚙️": "devops",
  "⚙": "devops",
  "👨‍💻": "dx",
  "🧪": "qa",
  "📊": "product",
  "🔔": "notifications",
  "🌍": "i18n",
  "🎨": "admin-experience",
  "💰": "finance",
  "🛡️": "ops",
  "🛡": "ops",
  "📚": "docs",
};

export function personasFrom(text = "") {
  const found = new Set();
  for (const [emoji, slug] of Object.entries(PERSONA_BY_EMOJI)) {
    if (text.includes(emoji)) found.add(slug);
  }
  return [...found];
}

/** `S-M` / `M–L` / `S (design)` → the single effort label that fits (the larger end). */
export function effortLabel(raw) {
  if (!raw) return null;
  const sizes = raw.toUpperCase().match(/\b(XL|L|M|S)\b/g) ?? [];
  if (!sizes.length) return null;
  const rank = { S: 0, M: 1, L: 2, XL: 3 };
  return sizes.reduce((a, b) => (rank[b] > rank[a] ? b : a));
}

export function parseBreakdown(path) {
  const text = readFileSync(path, "utf8");
  const lines = text.split("\n");

  const epicTitle = lines[0]
    .replace(/^#\s*/, "")
    .replace(/\s*\(task breakdown\)\s*$/, "")
    .trim();

  const tasks = [];
  let started = -1;
  let header = null;
  const flush = (end) => {
    if (!header) return;
    const body = lines.slice(started + 1, end).join("\n");
    tasks.push({ id: header.id, ...splitHeader(header.rest), fields: fields(body) });
  };
  lines.forEach((line, i) => {
    const m = line.match(TASK_HEADER);
    if (!m) return;
    flush(i);
    header = { id: m[1], rest: m[2] };
    started = i;
  });
  flush(lines.length);

  const ideas = [];
  const seen = new Set();
  const isHeading = (l) => /^##+\s/.test(l);
  const isIdeaHeading = (l) => /^##+\s+Candidate ideas/i.test(l);

  for (let i = 0; i < lines.length; i += 1) {
    if (!isIdeaHeading(lines[i])) continue;
    for (let j = i + 1; j < lines.length && !isHeading(lines[j]); j += 1) {
      const line = lines[j];
      const bullet = line.match(IDEA_BULLET);
      const row = !bullet && line.match(IDEA_ROW);
      if (!bullet && !row) continue;
      const id = (bullet ?? row)[1 + (bullet ? 1 : 0)];
      if (seen.has(id)) continue;
      seen.add(id);

      if (bullet) {
        const inBold = (bullet[3] ?? "").trim();
        let after = (bullet[4] ?? "").trim();
        for (let k = j + 1; k < lines.length && /^\s+\S/.test(lines[k]); k += 1) {
          if (IDEA_BULLET.test(lines[k]) || IDEA_ROW.test(lines[k])) break;
          after += ` ${lines[k].trim()}`;
        }
        after = after.trim();
        const body = [inBold, after].filter(Boolean).join(" ").trim();
        ideas.push({
          id,
          title: candidateTitle(inBold || after),
          body,
          promotedTo: body.match(PROMOTED_TO)?.[1] ?? null,
        });
        continue;
      }

      const inline = (row[2] ?? "").trim();
      const cells = row[3]
        .split("|")
        .map((c) => c.trim())
        .filter((c, k, a) => k < a.length - 1 || c);
      if (inline) {
        const landed = cells.join(" ");
        ideas.push({
          id,
          title: candidateTitle(inline),
          body: [inline, landed && `**Landed as:** ${landed}`].filter(Boolean).join("\n\n"),
          promotedTo: landed.match(LANDED_TASK)?.[1] ?? null,
        });
      } else {
        const [idea, target, effort, refs] = cells;
        ideas.push({
          id,
          title: candidateTitle(idea ?? ""),
          body: [
            idea,
            target && `**Target:** ${target}`,
            effort && `**Effort:** ${effort}`,
            refs && `**Refs:** ${refs}`,
          ]
            .filter(Boolean)
            .join("\n\n"),
          promotedTo: String(idea ?? "").match(PROMOTED_TO)?.[1] ?? null,
        });
      }
    }
  }

  const firstTask = lines.findIndex((l) => TASK_HEADER.test(l));
  const preamble = lines
    .slice(1, firstTask > 0 ? firstTask : lines.length)
    .join("\n")
    .trim();

  return { epicTitle, preamble, tasks, ideas };
}

/** Warnings a caller should surface rather than create a half-empty issue. */
export function lintTask(task) {
  const problems = [];
  if (!task.fields["Acceptance Criteria (AC)"]) problems.push("no acceptance criteria");
  if (!task.fields["Definition of Done (DoD)"]) problems.push("no definition of done");
  if (!task.fields["Goal / why"]) problems.push("no goal");
  if (!task.effort) problems.push("no effort");
  return problems;
}
