import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * @file scripts/gitlab/labels.mjs
 * @description The label vocabulary, and the guard `taxonomy.json` never had.
 *
 * `taxonomy.json` is the canonical set. Nothing enforced it: GitLab CREATES a
 * label silently when an unknown one is passed, and `sync-taxonomy.mjs` never
 * deletes — so a mistyped or invented label is permanent unless somebody
 * removes it by hand in project settings (#752).
 *
 * ## Why a stray label is worse than it looks
 *
 * It does not announce itself; it **splits a query**. A board filtered on
 * `type::chore` silently omits the `type::debt` issues, and the omission looks
 * exactly like "there are none". The whole point of a controlled vocabulary is
 * that a filter over it is complete, and one unknown value ends that with no
 * error anywhere. Both `type::debt` and `area::tooling` were minted this way
 * while filing round-8 findings; every command reported success.
 *
 * ## Two halves, because neither covers the other
 *
 * `assertKnownLabels` refuses at the point of use — the only place a person
 * reads a message and can still act on it. It cannot see a label minted by a
 * bare `glab issue create`, which is how both of the real ones were made, so
 * `unknownProjectLabels` is the drift half: it compares what the project
 * actually holds against this file. That one needs the network, which is why
 * it lives in `sync-taxonomy.mjs --check` and not in the gate.
 */

const here = dirname(fileURLToPath(import.meta.url));

/** Every label name `taxonomy.json` declares. */
export function canonicalLabels() {
  const taxonomy = JSON.parse(readFileSync(join(here, "taxonomy.json"), "utf8"));
  return taxonomy.labels.map((label) => label.name);
}

/** `type` of `type::chore`; undefined for an unscoped label. */
const scopeOf = (name) => (name.includes("::") ? name.slice(0, name.indexOf("::")) : undefined);

/** Levenshtein, small and local — the suggestion is the whole value of the refusal. */
function distance(a, b) {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j += 1) rows[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      rows[i][j] = Math.min(
        rows[i - 1][j] + 1,
        rows[i][j - 1] + 1,
        rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return rows[a.length][b.length];
}

/** The value half — `chore` of `type::chore`; the whole name when unscoped. */
const valueOf = (name) => (name.includes("::") ? name.slice(name.indexOf("::") + 2) : name);

/** Every canonical label sharing this one's scope (or every unscoped one). */
export function labelsInScopeOf(name, known = canonicalLabels()) {
  const scope = scopeOf(name);
  return known.filter((candidate) => scopeOf(candidate) === scope);
}

/**
 * A close typo, or nothing.
 *
 * Deliberately conservative. The first version returned the edit-distance
 * winner over the whole vocabulary, and on the two real strays it suggested
 * `type::idea` for `type::debt` and `area::content` for `area::tooling` —
 * both wrong. A confident wrong answer is worse than none, because it is the
 * one a hurried reader takes. So this compares only the VALUE halves within
 * the same scope, prefers a containment (`debt` → `tech-debt`), and otherwise
 * offers a name only within two edits. When it has nothing the caller lists
 * the scope instead, which is never wrong and is what a person actually needs.
 */
export function nearestLabel(name, known = canonicalLabels()) {
  const pool = labelsInScopeOf(name, known);
  if (pool.length === 0) return undefined;
  const value = valueOf(name);
  const contained = pool.find((candidate) => {
    const other = valueOf(candidate);
    return other.includes(value) || value.includes(other);
  });
  if (contained) return contained;
  const ranked = pool
    .map((candidate) => [candidate, distance(value, valueOf(candidate))])
    .sort((a, b) => a[1] - b[1]);
  const best = ranked[0];
  return best && best[1] <= 2 ? best[0] : undefined;
}

/**
 * Refuse any label the taxonomy does not declare. Throws naming the offender,
 * the nearest canonical value when there plausibly is one, and the whole
 * vocabulary of its scope; returns the labels unchanged otherwise.
 */
export function assertKnownLabels(labels) {
  const known = canonicalLabels();
  const strays = labels.filter((name) => !known.includes(name));
  if (strays.length === 0) return labels;
  const lines = strays.flatMap((name) => {
    const guess = nearestLabel(name, known);
    const scope = labelsInScopeOf(name, known);
    return [
      `  ${name} is not a label${guess ? ` — did you mean ${guess}?` : ""}`,
      scope.length > 0
        ? `    the ${scopeOf(name) ?? "unscoped"} vocabulary is: ${scope.join(", ")}`
        : `    taxonomy.json declares nothing in that scope at all`,
    ];
  });
  throw new Error(
    `label(s) not in scripts/gitlab/taxonomy.json:\n${lines.join("\n")}\n\n` +
      `GitLab CREATES an unknown label silently and nothing here deletes one, so this would be ` +
      `permanent — and a stray value splits every board filtered on its scope. Add it to ` +
      `taxonomy.json and re-sync if it is genuinely new.`,
  );
}

/** The project's labels that this file does not declare — the drift half. */
export function unknownProjectLabels(projectLabelNames) {
  const known = new Set(canonicalLabels());
  return projectLabelNames.filter((name) => !known.has(name));
}
