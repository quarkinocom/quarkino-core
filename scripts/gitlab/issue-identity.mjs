/**
 * @file scripts/gitlab/issue-identity.mjs
 * @description Which issue a task is — by its ID, not its title (#802).
 *
 * `create-issues.mjs` matched an existing issue by EXACT TITLE. A title is prose
 * and is meant to change; the task id is the stable key. So a bundle renamed in
 * its milestone document after the issue was minted read as a bundle with no
 * issue, and re-running the script minted a second one: T30.78 gained an
 * endpoint, was retitled from "The retention report" to "The retention report
 * and the purge dry-run", and the repair run created #766 beside #647.
 *
 * Every task issue's title begins with its id (`T30.78 — …`, `IDEA-40.7 — …`),
 * so the id is read off the title. Pure, so the matching is testable against a
 * fixture rather than the live tracker.
 */

/** A task or idea id at the start of an issue title, before its em dash. */
const KEYED_TITLE = /^((?:T\d+\.[A-Z]?\d+[a-z]?)|(?:IDEA-\d+(?:\.\d+)*[a-z]?))\s+—\s/;

/**
 * The stable key of an issue title, or null for a title that carries none
 * (an epic, a defect filed in prose).
 *
 * @param {string} title
 * @returns {string|null}
 */
export function titleKey(title) {
  return String(title).match(KEYED_TITLE)?.[1] ?? null;
}

/**
 * Every issue under its key.
 *
 * @template {{title: string}} I
 * @param {I[]} issues
 * @returns {Map<string, I[]>}
 */
export function indexByKey(issues) {
  const index = new Map();
  for (const issue of issues) {
    const key = titleKey(issue.title);
    if (!key) continue;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(issue);
  }
  return index;
}

/**
 * The existing issue a wanted title means — by its key when it has one, by the
 * exact title otherwise — or a refusal when the key is held twice.
 *
 * Two issues under one key is the state #766 left behind, and choosing either
 * would be a guess: the caller is told both and decides.
 *
 * @template {{title: string, iid: number}} I
 * @param {Map<string, I[]>} byKey
 * @param {Map<string, I>} byTitle
 * @param {string} wanted
 * @returns {{issue: I|null, ambiguous: I[]|null}}
 */
export function matchIssue(byKey, byTitle, wanted) {
  const key = titleKey(wanted);
  if (key) {
    const held = byKey.get(key) ?? [];
    if (held.length > 1) return { issue: null, ambiguous: held };
    if (held.length === 1) return { issue: held[0], ambiguous: null };
    return { issue: null, ambiguous: null };
  }
  return { issue: byTitle.get(wanted) ?? null, ambiguous: null };
}
