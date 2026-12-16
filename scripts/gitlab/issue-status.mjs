/**
 * @file scripts/gitlab/issue-status.mjs
 * @description Move an issue — or a whole milestone — between the status labels.
 *
 *   node scripts/gitlab/issue-status.mjs doing M61
 *   node scripts/gitlab/issue-status.mjs review M61 "MR !126 open"
 *   node scripts/gitlab/issue-status.mjs doing #195
 *   node scripts/gitlab/issue-status.mjs show M61
 *
 * This exists for parallel sessions. A worktree session claims its work before the
 * first edit and hands it back if it stops, and `status::in-progress` is how the other
 * sessions know something is taken. Doing that by hand through the API is three calls
 * and a label-name lookup, which is exactly the kind of chore that gets skipped.
 *
 * It uses the EXISTING labels — `status::ready`, `status::in-progress`, `status::done`
 * and the rest. No synonyms: a second vocabulary for the same idea is how a board stops
 * meaning anything.
 *
 * ## A milestone is claimed by NAME, and that is the whole point
 *
 * Until 2026-09-05 the only target was an issue number, and the flow in
 * `.claude/commands/do-milestone.md` told a lane to claim "the epic issue" of its
 * milestone. **The epic series ended at #116 / M48.** Every milestone since — M52
 * through M68, the entire parallel-milestone era — has none, so for fourteen
 * milestones the claim step had no valid target.
 *
 * That did not present as an error, which is why it survived. This command took any
 * integer, so a lane that inferred an iid got a SUCCESS on somebody else's issue. M61
 * did exactly that and wrote `status::in-review` onto #458, an unrelated M52 idea. The
 * review half is embarrassing and reversible in a minute; the CLAIM half is not, because
 * `status::in-progress` on an issue nobody is touching reads as *someone has this* and
 * silently stops the next session picking that work up.
 *
 * The diagnosis that matters is the lane's own: **an identifier with no local source of
 * truth is the one that gets guessed, and guessing looks exactly like knowing until it
 * is checked.** Every other identifier in that flow comes from a file a session can read
 * — the branch name, the breakdown filename, the report header. The epic iid was in none
 * of them.
 *
 * So the target is now the milestone's own name, which IS the flow's input, and
 * {@link resolveMilestone} **refuses to guess**: no match and ambiguous match are both
 * errors that name the candidates, never a best effort. A lock whose success carries no
 * information is not a lock.
 */

import { api, apiAll, project } from "./gl.mjs";
import { assertKnownLabels } from "./labels.mjs";

/** The status vocabulary, and the short word each is reached by. */
const STATUS = {
  backlog: "status::backlog",
  ready: "status::ready",
  doing: "status::in-progress",
  review: "status::in-review",
  done: "status::done",
  blocked: "status::blocked",
  deferred: "status::deferred",
};

// The map is a second copy of part of the vocabulary, so it is checked against
// the first (#752). A word added here whose label was never declared would mint
// it on the next call, permanently and silently — which is exactly how
// `status::declined` came to exist.
assertKnownLabels(Object.values(STATUS));

/**
 * Pick the one milestone a name means, or refuse.
 *
 * Two forms are accepted, and nothing else: the full title, or the leading id token —
 * `M61` for `M61 — Translation & AI Economics`. The id token is what a session actually
 * holds (it is `$1` of the milestone command), and the full title is what a human
 * pastes from the board.
 *
 * Exported, and pure over the milestone list, so the refusals can be tested without a
 * GitLab. They are the behaviour worth pinning: a resolver that returns a *best* match
 * for `M6` would hand a lane M60 and look like it worked.
 *
 * @param {{id:number,title:string}[]} milestones every milestone on the project
 * @param {string} needle the name given on the command line
 * @returns {{ok:true,milestone:object}|{ok:false,reason:"none"|"ambiguous",candidates:object[]}}
 */
export function resolveMilestone(milestones, needle) {
  const want = String(needle).trim();
  // The id token is everything before the em dash — `M62a` in `M62a — Locale Readiness`.
  // Split on the dash rather than on whitespace: several titles carry a hyphen inside
  // the name itself (`Round-5 Correctness Tail`), and one of them is a milestone id away
  // from being mistaken for a separator.
  const idToken = (title) => title.split("—")[0].trim();

  const exact = milestones.filter((m) => m.title.trim() === want);
  if (exact.length === 1) return { ok: true, milestone: exact[0] };
  if (exact.length > 1) return { ok: false, reason: "ambiguous", candidates: exact };

  // Case-insensitive on the id token only. `m61` and `M61` are the same milestone; a
  // title differing only in case would be a board problem, and is reported as ambiguous
  // rather than resolved silently.
  const byId = milestones.filter((m) => idToken(m.title).toLowerCase() === want.toLowerCase());
  if (byId.length === 1) return { ok: true, milestone: byId[0] };
  if (byId.length > 1) return { ok: false, reason: "ambiguous", candidates: byId };

  // Nothing matched. Offer what a mistyped or truncated id was probably reaching for —
  // as CANDIDATES to choose from, never as a pick. `M6` must not resolve to anything.
  const near = milestones.filter((m) =>
    idToken(m.title).toLowerCase().startsWith(want.toLowerCase()),
  );
  return { ok: false, reason: "none", candidates: near };
}

/**
 * What form of target the command line carries — one issue, one milestone, or neither.
 *
 * Exported and pure, because this is the grammar that closed #710 and a grammar is only
 * a fix while it still refuses. The old one had a single rule — *an integer is an issue
 * number* — and could not distinguish a number somebody looked up from one they
 * remembered, since both are integers. This one has no form that a remembered number
 * fits into by accident: `#195` is a deliberate act, and everything else is a name.
 *
 * @param {string|undefined} raw the target word from argv
 * @returns {{kind:"issue",iid:string}|{kind:"milestone",name:string}|{kind:"invalid",reason:"bare-number"|"not-a-number"|"empty"}}
 */
export function classifyTarget(raw) {
  const value = String(raw ?? "").trim();
  if (!value) return { kind: "invalid", reason: "empty" };
  // A bare integer is refused rather than read as an issue number. This is the #710
  // defect closed at the parser rather than at the caller's diligence.
  if (/^\d+$/.test(value)) return { kind: "invalid", reason: "bare-number" };
  if (value.startsWith("#")) {
    const iid = value.slice(1);
    return /^\d+$/.test(iid) ? { kind: "issue", iid } : { kind: "invalid", reason: "not-a-number" };
  }
  return { kind: "milestone", name: value };
}

function usage(message) {
  if (message) console.error(`error: ${message}\n`);
  console.error(
    [
      "usage: node scripts/gitlab/issue-status.mjs <status> <milestone|#issue> [--force] [--note] [note]",
      "       node scripts/gitlab/issue-status.mjs show <milestone|#issue>",
      "       node scripts/gitlab/issue-status.mjs claimed",
      "",
      `status: ${Object.keys(STATUS).join(" | ")}`,
      "",
      "  doing     claim it — before the worktree, before the first commit",
      "  ready     hand it back to the pile",
      "  blocked   something external holds it",
      "  review    pushed, MR open, waiting on the coordinator",
      "",
      "target:",
      "  M61                 the milestone, by its id token or its full title —",
      "                      applies to every issue in it. THIS is what a lane uses:",
      "                      the milestone name is the one identifier it already holds.",
      "  #195                one issue, by number. The `#` is required, so that an",
      "                      issue number can never be typed where a milestone was meant.",
      "",
      "A `note` is posted as a comment. Handing work back without saying where you",
      "stopped leaves the next session to rediscover it.",
      "",
      "`doing` refuses a closed issue, or one already in review or done, and `review`",
      "refuses a closed one (#995). `--force` is for genuine rework, and nothing else.",
    ].join("\n"),
  );
  process.exit(1);
}

/**
 * Command-line state, filled in by {@link parseArgv} and left undefined on import.
 *
 * Nothing is read from `process.argv` at module scope. The unit test imports this file
 * for {@link resolveMilestone}, and under a test runner `process.argv` holds the
 * runner's own arguments — an argv parse at import would read those, and `usage()`
 * calls `process.exit(1)`. A module that exits the process that imports it is not
 * testable, and the failure would present as the whole suite vanishing without a
 * failing assertion.
 */
let word;
let target;
let note = "";
let force = false;

/** `claimed` takes no target, so it is answered before the check that would refuse it. */
const NEEDS_NO_TARGET = new Set(["claimed"]);

/**
 * The note is positional, and every other script in this directory takes its text
 * behind a flag — so `--note "..."` gets typed here, and the flag word lands in the
 * comment body. It is silent: the comment posts, reads `--note Landed on ...`, and
 * only a later reader of the issue sees it. Thirteen notes were written that way
 * before anyone looked (wave 6, 2026-09-18). Accept the flag rather than refuse it;
 * the intent is never ambiguous.
 */
function stripNoteFlag(rest) {
  if (rest[0] === "--note") return rest.slice(1);
  if (rest[0]?.startsWith("--note=")) return [rest[0].slice("--note=".length), ...rest.slice(1)];
  return rest;
}

function parseArgv(raw) {
  const split = splitForce(raw);
  force = split.force;
  const [w, t, ...rest] = split.args;
  word = w;
  target = t;
  note = stripNoteFlag(rest).join(" ").trim();

  if (!word) usage();
  if (!NEEDS_NO_TARGET.has(word) && !target) usage();

  if (target === undefined) return;
  const form = classifyTarget(target);
  if (form.kind === "invalid") {
    usage(
      form.reason === "bare-number"
        ? `"${target}" is a bare number. Write "#${target}" for that issue, or the milestone name ` +
            `(e.g. "M61") to claim a whole milestone.`
        : `"${target}" is not an issue number`,
    );
  }
}
const statusLabels = (issue) => issue.labels.filter((l) => l.startsWith("status::"));

/**
 * Statuses a milestone-wide change must not overwrite.
 *
 * Each one is a decision somebody made and wrote down: this is blocked on
 * something outside the round, this was deferred, this was declined. A sweep
 * that flattens them turns `status::in-progress` onto an issue nobody is
 * touching — which is the same lie the claim guard above exists to prevent,
 * arriving from the other direction.
 *
 * Two lanes hit this within minutes of each other on 2026-09-05: `doing M60`
 * swept #211 (blocked on a milestone outside the round) and #210 (closed,
 * deferred) into in-progress, and `doing M62b` did the same to #672 (closed).
 * Both lanes noticed and repaired it by hand; the third would not have.
 */
export const PARKED = ["status::blocked", "status::deferred", "status::declined"];

/**
 * Split a milestone's issues into the ones a status change may write and the
 * ones it must leave alone, each with the reason it was left.
 *
 * Naming ONE issue explicitly (`#211`) always writes it — you cannot name an
 * issue by accident, and un-parking one deliberately is a real thing to want.
 * It is only the milestone-wide sweep that must be conservative, because there
 * the issues were selected by a query rather than by a person.
 */
export function partitionTargets(issues, wanted, kind) {
  if (kind !== "milestone") return { apply: issues, skip: [] };
  // 🔴 `done` is the one status a CLOSED issue is the target of, not an exception
  // to. Every other status describes work in flight, so a closed issue swept into
  // it is the 2026-09-05 incident; `done` describes work that ENDED, and an issue
  // reaches it by being closed. Skipping closed here meant `done <milestone>`
  // could only ever act on issues that were not done — so after a merge closed
  // them all it refused, and the whole milestone sat closed-but-`in-review` until
  // somebody moved the labels by hand. That happened at M65's cleanup and again
  // at M66's; the second time is what made it a rule rather than a chore.
  const closedIsWrong = wanted !== STATUS.done;
  const apply = [];
  const skip = [];
  for (const issue of issues) {
    const held = issue.labels.filter((l) => l.startsWith("status::"));
    const parked = held.find((l) => PARKED.includes(l));
    // Parked still wins, and it is checked SECOND on purpose: an issue closed as
    // declined or deferred is closed for the opposite reason to done, and marking
    // it done would overwrite somebody's decision with a merge's side effect.
    if (closedIsWrong && issue.state === "closed") skip.push({ issue, reason: "closed" });
    else if (parked && parked !== wanted) skip.push({ issue, reason: parked });
    else if (!closedIsWrong && issue.state === "opened")
      // `done` on an issue nothing closed. The merge did not execute its `Closes`
      // — #699's tail drop — and labelling it done would hide exactly that.
      skip.push({ issue, reason: "still open — nothing closed it" });
    else apply.push(issue);
  }
  return { apply, skip };
}

/**
 * Why an issue named explicitly must not be moved to `wanted`, or null (#995).
 *
 * The claim guard below refuses an issue that is `status::in-progress` — held by
 * another session RIGHT NOW. It did not look at anything else, so `doing #781`
 * succeeded on an issue that was closed, whose work had merged two minutes
 * earlier as !216, and whose label said `status::in-review`. The output printed
 * `[closed]` exactly the way a good claim prints `[opened]`. The lane nearly
 * rewrote six scenario documents that were already on `main`, and a closed
 * issue ended up carrying `status::in-progress` — the state the label lifecycle
 * exists to prevent.
 *
 * In a round of parallel lanes the list a session was briefed with goes stale
 * the moment another lane takes something out of order, so "the label is not
 * in-progress" is not the same as "nobody has done this". Refused:
 *
 * - `doing` on a CLOSED issue, or one at `status::in-review` or `status::done` —
 *   the work is finished, or finished and waiting on a merge;
 * - `review` on a closed issue — a closed issue does not go back to review.
 *
 * `--force` is the explicit escape for genuine rework, on the model of the `#`
 * the target already requires: a deliberate act, never a default. Exported and
 * pure over the issue, so the refusals are testable without a GitLab.
 *
 * @param {{state:string,labels:string[],closed_at?:string|null}} issue
 * @param {string} wanted the status label being written
 * @param {{closedBy?: string[]}} [context] the MRs that closed it, when known
 * @returns {string|null}
 */
export function claimRefusal(issue, wanted, context = {}) {
  const held = issue.labels.filter((l) => l.startsWith("status::"));
  const closed = issue.state === "closed";
  const when = issue.closed_at ? ` ${String(issue.closed_at).slice(0, 10)}` : "";
  const by = context.closedBy?.length ? `, by ${context.closedBy.join(", ")}` : "";
  if (wanted === STATUS.doing) {
    if (closed) {
      return `it is closed${when}${by}. Re-open it first if this is really being reworked.`;
    }
    if (held.includes(STATUS.review)) {
      return "it is status::in-review — the work is finished and waiting on a merge. Read its notes.";
    }
    if (held.includes(STATUS.done)) {
      return "it is status::done — the work is finished. Read its notes.";
    }
  }
  if (wanted === STATUS.review && closed) {
    return `it is closed${when}${by} — a closed issue does not go back to review. Re-open it first.`;
  }
  return null;
}

/**
 * Take `--force` out of the argument list, wherever it was typed.
 *
 * Only the exact word: a note is free text, and `--forced-rework` inside one is
 * prose rather than a flag.
 *
 * @param {string[]} argv
 * @returns {{args:string[],force:boolean}}
 */
export function splitForce(argv) {
  const args = argv.filter((arg) => arg !== "--force");
  return { args, force: args.length !== argv.length };
}

/** One line that carries enough identity to FALSIFY a wrong target. */
const identify = (issue) => {
  const ms = issue.milestone ? issue.milestone.title : "(no milestone)";
  return `#${issue.iid} [${issue.state}] ${issue.title}\n      milestone: ${ms}`;
};

/** Resolve the command-line target to the issues it names. */
async function resolveTarget() {
  const form = classifyTarget(target);
  if (form.kind === "issue") {
    const { iid } = form;
    return {
      kind: "issue",
      label: `#${iid}`,
      issues: [await api("GET", project(`issues/${iid}`))],
    };
  }

  const milestones = await apiAll(project("milestones"));
  const found = resolveMilestone(milestones, form.name);
  if (!found.ok) {
    const lines = found.candidates.map((m) => `      ${m.title}`);
    console.error(
      found.reason === "ambiguous"
        ? `error: "${target}" matches ${found.candidates.length} milestones — say which:\n${lines.join("\n")}`
        : `error: no milestone is named "${target}".` +
            (lines.length ? ` Did you mean:\n${lines.join("\n")}` : ""),
    );
    process.exit(1);
  }

  const issues = await apiAll(project(`milestones/${found.milestone.id}/issues`));
  if (issues.length === 0) {
    console.error(
      `error: "${found.milestone.title}" contains no issues. Refusing to report success for ` +
        `a status change that touched nothing — an empty target passes every check.`,
    );
    process.exit(1);
  }
  return { kind: "milestone", label: found.milestone.title, issues };
}

async function main() {
  const { kind, label, issues } = await resolveTarget();

  if (word === "show") {
    console.log(`${label} — ${issues.length} issue(s)`);
    for (const issue of issues) {
      console.log(`  ${identify(issue)}`);
      console.log(`      status: ${statusLabels(issue).join(", ") || "(none)"}`);
    }
    return;
  }

  const wanted = STATUS[word];
  if (!wanted) usage(`unknown status "${word}"`);

  // Claiming something another session holds is the one mistake worth refusing rather
  // than reporting. Two sessions on one issue is not a merge conflict — it is two
  // people writing the same file from different directories and neither finding out
  // until a rebase.
  //
  // Checked across the WHOLE target before anything is written, so a milestone claim is
  // all-or-nothing. A partial claim is the worst outcome available: half the board says
  // taken, half says free, and neither half is wrong about what it can see.
  // Closed and parked issues are removed from the target BEFORE the claim guard,
  // so the all-or-nothing rule is about the work this command would actually do.
  const { apply: targets, skip } = partitionTargets(issues, wanted, kind);
  if (skip.length) {
    console.log(`${label} — leaving ${skip.length} issue(s) alone:`);
    for (const { issue, reason } of skip) console.log(`  · ${identify(issue)}\n      ${reason}`);
    console.log("");
  }
  if (targets.length === 0) {
    console.error(
      `error: no issue in ${label} is eligible for ${wanted} — see the reasons above. ` +
        `Refusing to report success for a status change that touched nothing.`,
    );
    process.exit(1);
  }

  // An issue named EXPLICITLY is written whatever its parked state — you cannot
  // name one by accident — but not into a state that says its finished work is
  // unfinished (#995). A milestone sweep already leaves closed issues alone.
  if (kind === "issue" && !force) {
    const refused = [];
    for (const issue of targets) {
      const closedBy =
        issue.state === "closed"
          ? (await api("GET", project(`issues/${issue.iid}/closed_by`)).catch(() => [])).map(
              (mr) => `!${mr.iid}`,
            )
          : [];
      const reason = claimRefusal(issue, wanted, { closedBy });
      if (reason) refused.push({ issue, reason });
    }
    if (refused.length) {
      for (const { issue, reason } of refused) {
        console.error(`refusing ${wanted} on ${identify(issue)}
      ${reason}`);
      }
      console.error(`
Pass --force only if this is deliberate rework.`);
      process.exit(2);
    }
  }

  if (wanted === STATUS.doing) {
    const held = targets.filter((i) => statusLabels(i).includes(STATUS.doing));
    if (held.length) {
      console.error(`refusing to claim ${label} — ${held.length} issue(s) already in progress:`);
      for (const issue of held) console.error(`  ${identify(issue)}`);
      console.error(
        `\nAnother session may hold it. Check before taking it — do not assume the label is stale.`,
      );
      process.exit(2);
    }
  }

  // The plan is printed before it is executed, and it names each issue. #458 was moved
  // by a command whose entire output was "#458 (none) → status::in-review" — a line that
  // reads as success no matter which issue it landed on. A target that shows its title
  // and its milestone is one a mistake can be SEEN in.
  console.log(`${label} → ${wanted}  (${targets.length} issue(s))`);
  for (const issue of targets) {
    const held = statusLabels(issue);
    if (held.length === 1 && held[0] === wanted) {
      console.log(`  = ${identify(issue)}\n      already ${wanted}`);
      continue;
    }
    await api("PUT", project(`issues/${issue.iid}`), {
      remove_labels: held.join(","),
      add_labels: wanted,
    });
    console.log(`  ✓ ${identify(issue)}\n      ${held.join(",") || "(none)"} → ${wanted}`);
  }

  if (note) {
    for (const issue of targets) {
      await api("POST", project(`issues/${issue.iid}/notes`), { body: note });
    }
    console.log(`  noted on ${targets.length} issue(s): ${note}`);
  }

  if (kind === "milestone") {
    console.log(
      `\nNote: this covered the milestone's own issues. A defect filed OUTSIDE the milestone and ` +
        `fixed on the same branch is not in that set — move it with "#<iid>".`,
    );
  }
}

/** Every issue currently claimed — what a coordinator wants before dispatching. */
async function claimed() {
  const rows = await apiAll(
    project(`issues?state=opened&labels=${encodeURIComponent(STATUS.doing)}`),
  );
  if (rows.length === 0) {
    console.log("nothing is claimed.");
    return;
  }
  // Grouped by milestone, because that is the unit a lane takes. A flat list of issue
  // numbers cannot answer "is M63 free", which is the only question a coordinator asks.
  const byMilestone = new Map();
  for (const i of rows) {
    const key = i.milestone ? i.milestone.title : "(no milestone)";
    if (!byMilestone.has(key)) byMilestone.set(key, []);
    byMilestone.get(key).push(i);
  }
  for (const [milestone, issues] of [...byMilestone].sort()) {
    console.log(`${milestone} — ${issues.length} claimed`);
    for (const i of issues) console.log(`  #${i.iid} ${i.title}`);
  }
}

// Imported by the unit test for `resolveMilestone` alone; the CLI must not run then.
if (process.argv[1] && process.argv[1].endsWith("issue-status.mjs")) {
  parseArgv(process.argv.slice(2));
  if (word === "claimed") await claimed();
  else await main();
}
