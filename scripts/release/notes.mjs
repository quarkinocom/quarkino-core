// The release job's commit notes, as `.releaserc.json` names it: the
// conventionalcommits notes, kept under what GitHub accepts.
//
// GitHub refuses a release whose body is over 125,000 characters (422
// "Validation Failed"). 1.0.0-rc.2 carried 1,109 commits, and its notes alone
// were 136,311 characters: the tag was pushed, and the release refused. The
// upgrade notes follow these in the same body, so the commit notes keep to a
// budget that leaves them room.
//
// Under the budget the notes are left as they are. Over it, the commit links
// go first (the subject and its issue links stay); still over, the notes end at
// the last whole line that fits, with the comparison that lists everything.
import * as conventional from "@semantic-release/release-notes-generator";

/** What the commit notes may take of GitHub's 125,000 characters. */
export const NOTES_BUDGET = 100_000;

/** ` ([a8e1cb7](https://…/commit/a8e1cb7…))`: the link to one commit. */
const COMMIT_LINK = / \(\[[0-9a-f]{7,40}\]\([^)\s]*\/commit\/[0-9a-f]{7,40}\)\)/g;

/**
 * The notes, at most `budget` characters long. `compareUrl` names the full
 * list when lines have to be cut.
 */
export function fitNotes(notes, { budget = NOTES_BUDGET, compareUrl } = {}) {
  if (notes.length <= budget) return notes;
  const unlinked = notes.replace(COMMIT_LINK, "");
  if (unlinked.length <= budget) return unlinked;
  const tail = `\n\n…and more: the full list is ${compareUrl ?? "in the repository's history"}.\n`;
  const lines = unlinked.split("\n");
  let kept = "";
  let omitted = 0;
  for (const line of lines) {
    if (omitted === 0 && kept.length + line.length + 1 + tail.length <= budget) {
      kept += (kept === "" ? "" : "\n") + line;
    } else if (line.startsWith("* ")) {
      omitted += 1;
    }
  }
  return kept + tail.replace("…and more", `…and ${omitted} more`);
}

/** The comparison between the last release and this one, on the repository's host. */
function compareUrlOf(context) {
  const url = context.options?.repositoryUrl
    ?.replace(/^git\+/, "")
    .replace(/^git@github\.com:/, "https://github.com/")
    .replace(/\.git$/, "");
  const from = context.lastRelease?.gitTag;
  const to = context.nextRelease?.gitTag;
  return url && from && to ? `${url}/compare/${from}...${to}` : undefined;
}

export async function generateNotes(config, context) {
  const notes = await conventional.generateNotes(config, context);
  return fitNotes(notes, { compareUrl: compareUrlOf(context) });
}
