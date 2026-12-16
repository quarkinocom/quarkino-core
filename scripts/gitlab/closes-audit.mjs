/**
 * @file scripts/gitlab/closes-audit.mjs
 * @description Did the `Closes` list actually run? Audit a merge request's declared
 * references against the tracker, before and after the merge.
 *
 *   node scripts/gitlab/closes-audit.mjs check 124            # pre-merge: what will GitLab close?
 *   node scripts/gitlab/closes-audit.mjs snapshot 124         # pre-merge: record the parsed set
 *   node scripts/gitlab/closes-audit.mjs verify 124           # post-merge: what did it close?
 *
 * ## Why this exists (#699)
 *
 * GitLab silently executes a CONTIGUOUS PREFIX of a `Closes` list and drops the tail.
 * Observed on this instance: `!118` declared 6 and closed 4, `!121` declared 8 and
 * closed 4, `!119` declared 9 and closed 6, `!123` declared 5 and closed 4. Nine issues
 * were closed by hand in one round because somebody happened to look.
 *
 * ## The part that is easy to get wrong
 *
 * The pre-merge check — does GitLab's `closes_issues` match what we declared? — was run
 * on `!121` minutes before it merged, and it PASSED. It is a parse-time question, and
 * the tail-drop happens at execution time. So the two are separated here rather than
 * merged into one number:
 *
 *   - **never parsed**   — declared in the text, absent from `closes_issues`. A syntax
 *                          problem: our reference, our fix.
 *   - **parsed, not executed** — present in `closes_issues` before the merge, still open
 *                          after it. The tail-drop. Nothing about the text will fix it;
 *                          the issues get closed by hand and the count gets recorded.
 *
 * A verify with no snapshot can still name the issues left open — it just cannot say
 * which of the two happened, and it says so rather than guessing.
 *
 * ## Two scans, never a count
 *
 * A count passes both failures at once: drop a reference and add one, and the total is
 * unchanged. So the declared set is compared to the parsed set in BOTH directions, and
 * the declared set is scanned from the description AND every commit message, across
 * GitLab's whole closing-keyword vocabulary and every reference form.
 */

import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { api, apiAll, pause, project, PROJECT } from "./gl.mjs";

/**
 * GitLab's closing keywords, all of them. `Closes` is the one everybody writes; the
 * others close issues just as silently, and a scanner that knew only the first would
 * report a reference as undeclared when GitLab had parsed it perfectly well.
 */
const KEYWORD =
  /\b(?:clos(?:e|es|ed|ing)|fix(?:es|ed|ing)?|resolv(?:e|es|ed|ing)|implement(?:s|ed|ing)?)\b/gi;

/** `#12`, `group/project#12`, `project#12` — with the separators GitLab allows between them. */
const NEXT_REF = /^[\s:]*(?:(?:,|and|&)\s*)?([A-Za-z0-9][\w.\-/]*)?#(\d+)/;

/**
 * Every reference introduced by a closing keyword, in order.
 *
 * Order matters here and nowhere else in this file: the defect being audited is a
 * PREFIX being executed, so where a reference sits in the list is part of the evidence.
 */
export function scanDeclared(text, defaultPath) {
  const out = [];
  if (!text) return out;
  for (const match of text.matchAll(KEYWORD)) {
    let at = match.index + match[0].length;
    for (;;) {
      const ref = NEXT_REF.exec(text.slice(at));
      if (!ref) break;
      out.push({ path: ref[1] ?? defaultPath, iid: Number(ref[2]) });
      at += ref[0].length;
    }
  }
  return out;
}

/** `group/project#12` — one spelling, so a bare `#12` and a qualified one compare equal. */
const key = (ref) => `${ref.path}#${ref.iid}`;

async function projectPath() {
  const info = await api("GET", `projects/${PROJECT}`);
  return info.path_with_namespace;
}

/**
 * Does the merge request's head match the revision the caller is waiting for?
 *
 * A PREFIX, not equality (#753). `mr.sha` is GitLab's full forty characters and
 * `--sha` is whatever the caller typed — in practice the eight-character form every
 * other command in this repository prints. Those never compare equal, so the wait
 * below could not succeed and the warning fired on every run, having truncated both
 * sides to the same width:
 *
 *   warning: merge request head is f46e763b, expected f46e763b
 *
 * A warning showing two identical values is worse than no warning, because it is
 * exactly what a real mismatch looks like and it teaches the reader to scroll past
 * both.
 */
export const headMatches = (head, want) => typeof head === "string" && head.startsWith(want);

/**
 * Read `--sha` out of an argv, or throw.
 *
 * Refusing an implausible argument is half the fix. A typo used to degrade into
 * "waited the full minute, then warned" — indistinguishable from the push not having
 * landed, which is the confusion the flag exists to remove. Seven is git's own
 * minimum abbreviation; forty is the whole thing. Case is normalised so a SHA pasted
 * from anywhere works.
 */
export function shaArgument(argv) {
  const index = argv.indexOf("--sha");
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (typeof value !== "string" || !/^[0-9a-f]{7,40}$/i.test(value)) {
    throw new Error(
      `--sha expects 7 to 40 hex characters, got ${value === undefined ? "nothing" : `"${value}"`}`,
    );
  }
  return value.toLowerCase();
}

/**
 * The merge request, once its `sha` matches what was pushed.
 *
 * GitLab recomputes `closes_issues` from the description and the commits after a push,
 * and reading it too early answers a question about the previous revision. That is not
 * a stale answer, it is an answer about something else, and it is indistinguishable
 * from the right one.
 */
async function mergeRequest(iid, { sha, waitMs = 0 } = {}) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const mr = await api("GET", project(`merge_requests/${iid}`));
    if (!sha || headMatches(mr.sha, sha) || Date.now() > deadline) {
      if (sha && !headMatches(mr.sha, sha)) {
        // The head in full, deliberately. The message this replaces truncated both
        // sides to eight characters, which is a width at which a difference cannot
        // be shown — and is how a comparison that never matched survived being read.
        console.warn(
          `warning: merge request head is ${mr.sha}, which does not begin with the ` +
            `expected ${sha} — the answer below is about a different revision`,
        );
      }
      return mr;
    }
    await pause(3000);
  }
}

/** What GitLab PARSED — the set it intends to close. */
async function parsedRefs(iid, defaultPath) {
  const issues = await apiAll(project(`merge_requests/${iid}/closes_issues`));
  return issues.map((issue) => ({
    path: issue.references?.full?.split("#")[0] || defaultPath,
    iid: issue.iid,
    state: issue.state,
  }));
}

/**
 * The parsed set, once GitLab has computed one.
 *
 * `closes_issues` is empty for the first seconds after a merge request is created or
 * pushed to, and an empty answer read then is not "GitLab parsed nothing" — it is
 * "GitLab has not answered yet". The two are the same JSON. Run seconds after
 * `glab mr create`, the first version of this reported that a merge request declaring
 * ten references would close NONE of them, which is the tool being confidently wrong;
 * that it was wrong towards alarm rather than silence is luck, not design.
 *
 * So it waits, and if it times out it says which of the two it cannot distinguish
 * rather than picking one.
 */
async function parsedRefsWhenReady(iid, defaultPath, expected, waitMs = 45_000) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const parsed = await parsedRefs(iid, defaultPath);
    if (parsed.length > 0 || expected === 0) return parsed;
    if (Date.now() > deadline) {
      console.warn(
        `warning: \`closes_issues\` is still empty after ${Math.round(waitMs / 1000)}s while ${expected} ` +
          `references are declared. That is either GitLab parsing none of them or GitLab not having ` +
          `answered yet, and this cannot tell which — re-run before drawing a conclusion.`,
      );
      return parsed;
    }
    await pause(3000);
  }
}

/** What the humans DECLARED — description plus every commit message on the branch. */
async function declaredRefs(mr, iid, defaultPath) {
  const commits = await apiAll(project(`merge_requests/${iid}/commits`));
  const sources = [
    { where: "description", text: mr.description },
    ...commits.map((c) => ({ where: `commit ${c.short_id}`, text: `${c.title}\n${c.message}` })),
  ];
  // Every source that declares a reference, not just the first. Which vectors a
  // reference had is the question the audit turns on: a reference declared only in the
  // description has one chance to be executed, and the description's list is the one
  // observed truncating.
  const byRef = new Map();
  for (const source of sources) {
    for (const ref of scanDeclared(source.text, defaultPath)) {
      const existing = byRef.get(key(ref));
      if (existing) existing.where.push(source.where);
      else byRef.set(key(ref), { ...ref, where: [source.where] });
    }
  }
  return [...byRef.values()];
}

/**
 * How an issue reached its current state — and, when it is closed, WHAT closed it.
 *
 * `source_merge_request_id` on the state event is the exact answer and the only exact
 * one available. Two things that look like it are not:
 *
 *   - `GET issues/:iid/closed_by` returns the merge requests that DECLARE the issue —
 *     it answered `[121]` for both an issue `!121` closed and one it dropped and a
 *     person closed three minutes later. It reports the declaration, which is the
 *     thing under suspicion.
 *   - `closed_by` on the issue is the USER, which is the person who clicked merge in
 *     one case and the person who cleaned up afterwards in the other. Same name.
 *
 * The state event carries the merge request's global `id`, not its `iid`, so the
 * comparison is against `mr.id` and a confusion between the two would silently
 * classify every executed closure as a hand-close.
 *
 * There are TWO execution paths and the first draft of this script knew one. GitLab
 * closes an issue from the merge request's description (`source_merge_request_id`) and
 * ALSO from any commit message pushed to the default branch (`source_commit`) — and the
 * two lists truncate independently. Counting only the first reported `!120` as 2 of 4
 * when it had executed all four, and `!119` as 2 of 9 when six had run. A closure with
 * both fields null is the hand-close.
 */
async function issueClosure(ref) {
  const encoded = encodeURIComponent(ref.path);
  const issue = await api("GET", `projects/${encoded}/issues/${ref.iid}`);
  if (issue.state !== "closed") return { state: issue.state };
  const events = await apiAll(`projects/${encoded}/issues/${ref.iid}/resource_state_events`);
  const closure = [...events].reverse().find((event) => event.state === "closed");
  return {
    state: "closed",
    closedAt: issue.closed_at,
    byMergeRequestId: closure?.source_merge_request_id ?? null,
    byCommit: closure?.source_commit ?? null,
  };
}

const snapshotPath = (iid) =>
  process.env.CLOSES_AUDIT_DIR
    ? `${process.env.CLOSES_AUDIT_DIR}/closes-audit-${iid}.json`
    : `/tmp/closes-audit-${iid}.json`;

// --- subcommands ------------------------------------------------------------

/** Pre-merge, and KEPT rather than replaced: it catches parse-time loss, which is real. */
async function check(iid) {
  const path = await projectPath();
  const mr = await mergeRequest(iid);
  const declared = await declaredRefs(mr, iid, path);
  const parsed = await parsedRefsWhenReady(iid, path, declared.length);
  const parsedKeys = new Set(parsed.map(key));
  const declaredKeys = new Set(declared.map(key));

  // Both directions, never a count: a dropped reference and an added one cancel out.
  const unparsed = declared.filter((ref) => !parsedKeys.has(key(ref)));
  const unexpected = parsed.filter((ref) => !declaredKeys.has(key(ref)));

  console.log(`!${iid} — ${mr.title}`);
  console.log(
    `  declared (description + ${declared.length} refs scanned): ${declared.map(key).join(", ") || "none"}`,
  );
  console.log(`  parsed by GitLab: ${parsed.map(key).join(", ") || "none"}`);
  if (unparsed.length) {
    console.log(`\n  ✗ declared and NOT parsed — GitLab will not close these:`);
    for (const ref of unparsed) console.log(`      ${key(ref)}  (from ${ref.where.join(", ")})`);
  }
  if (unexpected.length) {
    console.log(`\n  ✗ parsed and NOT declared — this scanner missed a reference GitLab found:`);
    for (const ref of unexpected) console.log(`      ${key(ref)}`);
  }
  if (!unparsed.length && !unexpected.length) {
    console.log(`\n  ✓ the two agree.`);
    console.log(
      `  This says NOTHING about execution. ${parsed.length} refs parsed; the longest list ` +
        `observed executing whole on this instance is 4. Run \`snapshot\`, then \`verify\` after the merge.`,
    );
  }
  return unparsed.length + unexpected.length === 0;
}

/** Pre-merge: freeze the parsed set, because after the merge it cannot be recovered. */
async function snapshot(iid) {
  const path = await projectPath();
  const sha = shaArgument(process.argv);
  const mr = await mergeRequest(iid, { sha, waitMs: 60_000 });
  const declared = await declaredRefs(mr, iid, path);
  const parsed = await parsedRefsWhenReady(iid, path, declared.length);
  const record = {
    iid,
    sha: mr.sha,
    title: mr.title,
    takenAt: new Date().toISOString(),
    declared: declared.map((ref) => ({ ...ref, ref: key(ref) })),
    parsed: parsed.map((ref) => ({ ...ref, ref: key(ref) })),
  };
  const file = snapshotPath(iid);
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  console.log(
    `!${iid} @ ${mr.sha.slice(0, 8)} — ${declared.length} declared, ${parsed.length} parsed`,
  );
  console.log(`snapshot written to ${file}`);
}

/**
 * Post-merge: what actually happened, and — with a snapshot — why.
 *
 * Closure is asynchronous, so an issue read a second after the merge is open for a
 * reason that has nothing to do with this defect. It polls until the declared set stops
 * changing rather than reading once and believing it.
 */
async function verify(iid, waitMs = 45_000) {
  const path = await projectPath();
  const mr = await mergeRequest(iid);
  const declared = await declaredRefs(mr, iid, path);
  const file = snapshotPath(iid);
  const snap = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  const parsedBefore = snap ? new Set(snap.parsed.map((r) => r.ref)) : null;

  let closures = new Map();
  const deadline = Date.now() + waitMs;
  for (;;) {
    closures = new Map();
    for (const ref of declared) closures.set(key(ref), await issueClosure(ref));
    const pending = [...closures.values()].filter((c) => c.state !== "closed").length;
    if (pending === 0 || Date.now() > deadline) break;
    await pause(5000);
  }

  // Every sha this merge put on the default branch: the branch's own commits and the
  // merge commit. A closure naming one of them was executed by this merge through the
  // commit-message path, which is a different list from the description's and truncates
  // on its own schedule.
  const branchCommits = await apiAll(project(`merge_requests/${iid}/commits`));
  const mine = new Set(
    [...branchCommits.map((commit) => commit.id), mr.merge_commit_sha, mr.squash_commit_sha].filter(
      Boolean,
    ),
  );

  const rows = declared.map((ref, index) => {
    const closure = closures.get(key(ref));
    let verdict;
    if (closure.state === "closed" && closure.byMergeRequestId === mr.id) {
      verdict = "executed by this merge";
    } else if (closure.state === "closed" && closure.byCommit && mine.has(closure.byCommit)) {
      verdict = "executed by this merge";
      closure.viaCommit = closure.byCommit.slice(0, 8);
    } else if (closure.state === "closed") {
      // Closed, and not by this merge. Retrospectively this is the tail-drop with the
      // evidence tidied away: somebody noticed and closed it by hand. The issue's own
      // `state` cannot tell the two apart, which is why a post-merge audit that reads
      // only `state` reports a clean sweep on a merge that dropped half its list.
      verdict = closure.byMergeRequestId
        ? `closed by merge request id ${closure.byMergeRequestId}, not this one`
        : closure.byCommit
          ? `closed by commit ${closure.byCommit.slice(0, 8)}, which is not on this branch`
          : "NOT EXECUTED — closed by hand afterwards";
    } else if (parsedBefore === null) {
      verdict = "still open — no snapshot, so parse and execution cannot be separated";
    } else if (parsedBefore.has(key(ref))) {
      verdict = "PARSED, NOT EXECUTED — the tail-drop";
    } else {
      verdict = "never parsed — the reference itself is wrong";
    }
    const inDescription = ref.where.includes("description");
    const commits = ref.where.filter((w) => w !== "description").length;
    return {
      position: index + 1,
      ref: key(ref),
      state: closure.state,
      inDescription,
      commits,
      vectors:
        [inDescription ? "description" : null, commits ? `${commits} commit(s)` : null]
          .filter(Boolean)
          .join(" + ") || "—",
      verdict: closure.viaCommit ? `${verdict} (via commit ${closure.viaCommit})` : verdict,
    };
  });

  const short = (ref) => ref.replace(`${path}#`, "#");
  console.log(
    `!${iid} — ${mr.title}  (${mr.state}${mr.merged_at ? `, merged ${mr.merged_at}` : ""})`,
  );
  if (!snap) {
    console.log(
      `  no snapshot at ${file}: an issue still OPEN cannot be attributed to parse or execution`,
    );
  }
  console.log(`\n  #  reference   declared in            state    what closed it`);
  for (const row of rows) {
    console.log(
      `  ${String(row.position).padEnd(2)} ${short(row.ref).padEnd(11)} ${row.vectors.padEnd(21)} ` +
        `${String(row.state).padEnd(8)} ${row.verdict}`,
    );
  }

  const executed = rows.filter((r) => r.verdict.startsWith("executed by this merge"));
  // The prefix, which is the shape of the defect: GitLab runs a contiguous run from the
  // top and abandons the rest. Reported as a measurement, because it is an observed
  // behaviour of this instance and not a documented limit — it has been 4, 4 and 6.
  const firstMiss = rows.findIndex((r) => !r.verdict.startsWith("executed by this merge"));
  const prefix = firstMiss === -1 ? rows.length : firstMiss;
  console.log(
    `\n  declared ${rows.length} · executed by this merge ${executed.length} · executed prefix ${prefix}`,
  );
  // The two vectors, counted apart. They truncate independently, so a merge that
  // executed six can still have run only two from its description — and a summary that
  // reported six would have hidden the number that is actually bounded.
  const viaDescription = rows.filter((r) => r.verdict === "executed by this merge").length;
  const viaCommit = executed.length - viaDescription;
  console.log(
    `  by vector: description ${viaDescription} · commit message ${viaCommit} · by hand ${rows.length - executed.length}`,
  );

  // The number that is actually bounded. `executed prefix` mixes the two vectors and so
  // reads high on a merge whose commits did the work — which is how "the prefix length
  // varies: 4, 4, 6" got written down. Counted apart, the description's own reach has
  // never exceeded four on this instance.
  const descriptionRows = rows.filter((row) => row.inDescription);
  const alreadyClosedByCommit = (row) => row.verdict.includes("via commit");
  const descriptionReach = descriptionRows.findIndex(
    (row) => !row.verdict.startsWith("executed by this merge"),
  );
  console.log(
    `  the description declared ${descriptionRows.length} and its reach ends at position ` +
      `${descriptionReach === -1 ? descriptionRows.length : descriptionReach}` +
      `${descriptionRows.some(alreadyClosedByCommit) ? " (some of those were already closed by a commit, so this is an upper bound)" : ""}`,
  );
  const contiguous = executed.length === prefix;
  if (!contiguous) {
    console.log(
      `  note: the executed set is NOT a prefix — ${executed.map((r) => short(r.ref)).join(", ")}. ` +
        `The prefix hypothesis does not hold on this merge; record it, it is new.`,
    );
  }
  const missed = rows.filter((r) => !r.verdict.startsWith("executed by this merge"));
  if (missed.length) {
    console.log(
      `  ✗ ${missed.length} of ${rows.length} not executed: ${missed.map((r) => short(r.ref)).join(", ")}`,
    );
    console.log(`    Close them by hand, then record the prefix length here and in the runbook.`);
    return false;
  }
  console.log(`  ✓ every declared reference was closed by this merge.`);
  return true;
}

// The CLI runs only when this file IS the command. `scanDeclared` is imported by
// `test/unit/closes-audit-scan.test.ts`, and without this guard that import would run
// the argument parser and exit the test worker with code 2.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [command, iidArg] = process.argv.slice(2);
  const iid = Number(iidArg);
  if (!command || !Number.isInteger(iid)) {
    console.error(
      [
        "usage: node scripts/gitlab/closes-audit.mjs <check|snapshot|verify> <mr-iid>",
        "",
        "  check     pre-merge: declared vs parsed, both directions",
        "  snapshot  pre-merge: freeze the parsed set (add --sha <sha> to wait for a push to land;",
        "            short or full, 7-40 hex characters)",
        "  verify    post-merge: which declared refs actually closed, and why the rest did not",
      ].join("\n"),
    );
    process.exit(2);
  }
  const run = { check, snapshot, verify }[command];
  if (!run) {
    console.error(`error: unknown command "${command}"`);
    process.exit(2);
  }
  // Before the first request, so a mistyped `--sha` fails in a second rather than
  // after a minute of waiting for a revision that cannot exist (#753).
  try {
    shaArgument(process.argv);
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(2);
  }
  const ok = await run(iid);
  process.exit(ok === false ? 1 : 0);
}
