import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// Plain `.mjs` scripts with no declarations, taken as namespaces — the reason
// is in `issue-status-milestone.test.ts`: a named-import list that prettier
// splits moves the specifier out from under its directive.
// @ts-expect-error — no declaration file for a plain .mjs script.
import * as breakdown from "../../scripts/gitlab/parse-breakdown.mjs";
// @ts-expect-error — no declaration file for a plain .mjs script.
import * as identity from "../../scripts/gitlab/issue-identity.mjs";
// @ts-expect-error — no declaration file for a plain .mjs script.
import * as criteriaModule from "../../scripts/gitlab/criteria.mjs";

/**
 * The milestone documents and the tracker agree, task by task (#802).
 *
 * On 2026-09-10, 35 of M30's 131 bundles had no issue at all — 141 endpoints in
 * the plan and invisible to the tracker, under a programme whose promise is that
 * an endpoint cannot escape it. Every check that existed pointed elsewhere:
 * `gen:index:check` proves the mirror is well-formed, `gen:bundles:check` proves
 * the document matches the code, and nothing compared the document with the
 * tracker. So a bundle with no issue was invisible from both ends.
 *
 * Read against `docs/ISSUES.md`, the committed mirror, rather than the network:
 * it lists every issue and is regenerated from the tracker, so this runs in the
 * suite offline. A task added to a document fails here until its issue exists
 * AND the mirror has been regenerated — which is the prompt to do both.
 */

const { parseBreakdown } = breakdown as {
  parseBreakdown: (path: string) => { tasks: { id: string; title: string }[] };
};
const { indexByKey, matchIssue } = identity as {
  indexByKey: <I extends { title: string }>(issues: I[]) => Map<string, I[]>;
  matchIssue: <I extends { title: string; iid: number }>(
    byKey: Map<string, I[]>,
    byTitle: Map<string, I>,
    wanted: string,
  ) => { issue: I | null; ambiguous: I[] | null };
};

const { criteriaOf, criteriaDigest, sectionsOf } = criteriaModule as {
  criteriaOf: (text: string | null | undefined) => string[] | null;
  criteriaDigest: (items: string[] | null) => string | null;
  sectionsOf: (doc: string) => Map<string, string>;
};

interface MirroredIssue {
  iid: number;
  title: string;
}

/**
 * Tasks whose work was delivered under ANOTHER task's issue, each naming it.
 *
 * Not an exemption from having an issue — a pointer to the one that carries the
 * work, checked to exist. An entry for a task that has since got its own issue,
 * or that no document holds, fails as stale.
 */
const CARRIED_ELSEWHERE: Readonly<Record<string, { by: string; reason: string }>> = {
  "T30.236": {
    by: "T54.8",
    reason:
      "the public place tree's reads below the provinces continue the provinces route T54.8 " +
      "built on the division tree; the work was tracked on the new tracker, in the division " +
      "packs proposal (#193) and its pull requests.",
  },
  "T30.237": {
    by: "T54.8",
    reason:
      "the division packs' endpoints continue the division tree T54.8 built; the work was " +
      "tracked on the new tracker, in the division packs proposal (#193) and its pull requests.",
  },
  "T30.238": {
    by: "T30.67",
    reason:
      "the departments' endpoints (ADR D-011) extend an organisation's memberships, which T30.67 " +
      "covers; the work is tracked on the new tracker's epic #181, which carries their checklist.",
  },
  "T30.240": {
    by: "T30.39",
    reason:
      "the helpdesk desk's reads (#182 C5a, ADR D-011) are an operator's support queue, as the " +
      "cases desk T30.39 is; the work is tracked on the new tracker's epic #182, which carries its checklist.",
  },
  "T30.241": {
    by: "T30.39",
    reason:
      "the helpdesk desk's writes (#182 C5b, ADR D-011) are an operator's work on a support queue, " +
      "as the cases desk T30.39 is; the work is tracked on the new tracker's epic #182, which carries its checklist.",
  },
  "T30.242": {
    by: "T30.39",
    reason:
      "the helpdesk's requester routes (#182 C6, ADR D-011) are a customer's own support cases, as " +
      "the cases routes T30.39 are; the work is tracked on the new tracker's epic #182, which carries its checklist.",
  },
  "T30.243": {
    by: "T30.39",
    reason:
      "the helpdesk's guest routes (#182 C6, ADR D-011) are a guest's own support case, as the " +
      "cases routes T30.39 are; the work is tracked on the new tracker's epic #182, which carries its checklist.",
  },
  "T30.244": {
    by: "T30.34",
    reason:
      "the terms of every vocabulary (#222) are the taxonomies' terms T30.34 covers, read across " +
      "vocabularies for a picker; the work is tracked on the new tracker's #222.",
  },
  "T30.245": {
    by: "T30.64",
    reason:
      "the actions the audit log can hold (#222) are the filter values of the audit log T30.64 " +
      "covers; the work is tracked on the new tracker's #222.",
  },
  "T30.246": {
    by: "T30.16",
    reason:
      "the step-up's phone code is account security, which T30.16 covers and which is at the " +
      "ten-endpoint cap; an account's own back-in-stock requests ride with it as the same " +
      "passwordless customer. The work is tracked on the new tracker, in the storefront work's pull request.",
  },
  "T30.247": {
    by: "T30.41",
    reason:
      "the gift packaging options an operator keeps sit on the shipping screen and are priced like " +
      "its rates, which T30.41 covers; the work is tracked on GitHub with the storefront orders " +
      "pull request, which carries its checklist.",
  },
  "T30.248": {
    by: "T30.56",
    reason:
      "the people of an organisation (#222, D-013) are the users' list T30.56 covers, for the operators " +
      "of one organisation; the work is tracked on the new tracker's #222.",
  },
  "T30.249": {
    by: "T30.39",
    reason:
      "the helpdesk's routing, status and heartbeat (#182 C8, ADR D-011) hand out an operator's " +
      "support queue, as the cases desk T30.39 does; the work is tracked on the new tracker's epic #182, which carries its checklist.",
  },
  "T30.250": {
    by: "T30.39",
    reason:
      "the helpdesk's canned replies and a guest's new link (#182 C11, ADR D-011) serve an " +
      "operator's support desk, as the cases desk T30.39 does; the work is tracked on the new tracker's epic #182, which carries its checklist.",
  },
  "T30.251": {
    by: "T30.12",
    reason:
      "what goes with a basket is read from the basket's own lines, which T30.12 covers; the work " +
      "is tracked on GitHub with the storefront orders pull request, which carries its checklist.",
  },
  "T30.252": {
    by: "T30.39",
    reason:
      "the helpdesk's chat widgets (#183 D2, ADR D-011) are where a support case starts from a " +
      "site, as the cases routes T30.39 are; the work is tracked on the new tracker's epic #183, which carries its checklist.",
  },
  "T30.253": {
    by: "T30.39",
    reason:
      "a live chat's end, transfer and conversion to a ticket (#183 D6, ADR D-011) are an " +
      "operator's handling of a support case, as the cases routes T30.39 are; the work is tracked on the new tracker's epic #183, which carries its checklist.",
  },
  "T30.254": {
    by: "T30.39",
    reason:
      "the chat widget's public API, the widget, its visitor and a chat's thread (#183 D3, ADR D-011), " +
      "is where a support case starts from a site, as the cases routes T30.39 are; the work is tracked on the new tracker's epic #183, which carries its checklist.",
  },
  "T30.255": {
    by: "T30.39",
    reason:
      "the chat widget's public API, a chat's end, rating, transcript, files and live updates (#183 D3, ADR D-011), " +
      "continues a support case from a site, as the cases routes T30.39 do; the work is tracked on the new tracker's epic #183, which carries its checklist.",
  },
  "T30.256": {
    by: "T30.39",
    reason:
      "the helpdesk's live typing and viewers (#183 D7, ADR D-011 K4) serve an operator's " +
      "support desk, as the cases desk T30.39 does; the work is tracked on the new tracker's epic #183, which carries its checklist.",
  },
  "T30.257": {
    by: "T30.39",
    reason:
      "the helpdesk's visitor bans (#183 D9, ADR D-011) moderate who may open a support case from " +
      "a site, as the cases routes T30.39 do; the work is tracked on the new tracker's epic #183, which carries its checklist.",
  },
  "T30.258": {
    by: "T30.39",
    reason:
      "the desk's files (ADR D-011 §9.4) are a support case's documents, opened by the operator " +
      "who may see the case, as the cases desk T30.39 does; the work is tracked on the new " +
      "tracker's epic #182, which carries its checklist.",
  },
  "T30.260": {
    by: "T30.39",
    reason:
      "an operator's own chat limit (#183, ADR D-011) is a setting of an operator's support desk, " +
      "as the cases desk T30.39 is; the work is tracked on the new tracker's epic #183, which carries its checklist.",
  },
  "T30.261": {
    by: "T30.50",
    reason:
      "the delivery seats that orders hold over a range of days (#348) are the admin orders of T30.50, " +
      "which is at its ten-endpoint cap; the work is tracked on GitHub's #348, which carries its checklist.",
  },
  "T30.262": {
    by: "T30.64",
    reason:
      "an operator takes a subscriber off on request, on the list T30.64 covers; the owner approved it " +
      "with the work of #358, on the new tracker.",
  },
  "T30.263": {
    by: "T30.37",
    reason:
      "a file's malware check is asked for again, in the media library; the owner approved it with the " +
      "work of #358, on the new tracker.",
  },
  "T30.259": {
    by: "T30.39",
    reason:
      "who can take a conversation, the transfer's and the assignment's picker (#183, ADR D-011), " +
      "serves an operator's support desk, as the cases desk T30.39 does; the work is tracked on the new tracker's epic #183, which carries its checklist.",
  },
  "T30.231": {
    by: "T60.9",
    reason:
      "the storage locations' endpoints (ADR D-010) continue the per-policy storage backend; " +
      "the work was tracked on the new tracker's issue #158, which carries their checklist.",
  },
  "T30.232": {
    by: "T60.9",
    reason:
      "the storage migrations' endpoints (ADR D-010 B and C) continue the per-policy storage " +
      "backend; the work was tracked on the new tracker's issue #158, which carries their checklist.",
  },
  "T30.229": {
    by: "T30.47",
    reason:
      "three reads by id (#129) that the cap of ten endpoints cut out of the customer-group " +
      "bundle's claim; the work is the same resource's, and the new tracker's issue is #129.",
  },
  "T30.234": {
    by: "T60.9",
    reason:
      "a person's link to their own private file (ADR D-010) continues the signed links of the " +
      "storage work; it was tracked on the new tracker's issue #178, which carries its checklist.",
  },
  "T30.233": {
    by: "T30.82",
    reason:
      "the stock locations' list (#172) that the cap of ten endpoints cut out of the stock " +
      "vocabulary bundle's claim; the work is the same resource's, the transfer's locations.",
  },
  "T30.235": {
    by: "T30.63",
    reason:
      "the instance's languages (#20 D14, ADR D-012 D): three endpoints of the i18n route file, " +
      "whose bundle is the translation workbench's; the new tracker's issue is #20.",
  },
  "T30.239": {
    by: "T30.63",
    reason:
      "the system's messages, overridden (#20 D14, ADR D-012 C): four endpoints of the i18n " +
      "route file, whose bundle is the translation workbench's; the new tracker's issue is #20.",
  },
  "T30.230": {
    by: "T30.64",
    reason:
      "one subscriber by id (#20, 1470 D7) that the cap of ten endpoints cut out of the " +
      "observability bundle's claim; the work is the same resource's, the list's.",
  },
  "T36.3a": {
    by: "T60.3",
    reason:
      "presigned grants, deferred by D36.1 and delivered by M60 as grant issuance (`POST " +
      "/media/uploads`) — the document marks the task DEFERRED and keeps it as the design record.",
  },
  "T36.3b": {
    by: "T60.4",
    reason: "the confirm step, deferred by D36.1 and delivered by M60 under the same name.",
  },
  "T36.3c": {
    by: "T60.5",
    reason: "the orphan sweep, deferred by D36.1 and delivered by M60 under the same name.",
  },
};

function mirroredIssues(): MirroredIssue[] {
  const mirror = readFileSync("docs/ISSUES.md", "utf8");
  return [...mirror.matchAll(/^- \[[ x]\] \*\*#(\d+)\*\* `[\w-]+` (.+)$/gm)].map((match) => ({
    iid: Number(match[1]),
    title: match[2]!,
  }));
}

function milestoneDocuments(): { milestone: string; path: string }[] {
  const taxonomy = JSON.parse(readFileSync("scripts/gitlab/taxonomy.json", "utf8")) as {
    milestones: { title: string; doc?: string }[];
  };
  return taxonomy.milestones
    .filter((milestone) => milestone.doc)
    .map((milestone) => ({
      milestone: milestone.title.split(" —")[0]!,
      path: `docs/milestones/${milestone.doc}`,
    }));
}

describe("every task in a milestone document has exactly one issue (#802)", () => {
  const issues = mirroredIssues();
  const byKey = indexByKey(issues);
  const documents = milestoneDocuments();

  it("reads a real population — a parse that found nothing would pass everything below", () => {
    expect(issues.length).toBeGreaterThan(1000);
    expect(documents.length).toBeGreaterThan(15);
    const missing = documents.filter((document) => !existsSync(document.path));
    expect(missing, "taxonomy.json names a breakdown that is not there").toEqual([]);
  });

  it("no task is missing from the tracker, and none is in it twice", () => {
    const none: string[] = [];
    const twice: string[] = [];
    let tasks = 0;
    for (const { milestone, path } of documents) {
      for (const task of parseBreakdown(path).tasks) {
        tasks += 1;
        const held = byKey.get(task.id) ?? [];
        if (held.length > 1) {
          twice.push(
            `${milestone} ${task.id} → ${held.map((issue) => `#${issue.iid}`).join(", ")}`,
          );
        }
        if (held.length === 0 && !CARRIED_ELSEWHERE[task.id]) {
          none.push(`${milestone} ${task.id} — ${task.title}   (${path})`);
        }
      }
    }
    expect(tasks).toBeGreaterThan(300);
    expect(
      none,
      "these tasks are in a milestone document and have no issue, so the tracker cannot see " +
        "them. Mint it (`node scripts/gitlab/create-issues.mjs --m <M>`), then regenerate the " +
        "mirror (`node scripts/gitlab/build-index.mjs`) — or, if another task's issue carried " +
        "the work, record it in CARRIED_ELSEWHERE here:\n  " +
        none.join("\n  "),
    ).toEqual([]);
    expect(
      twice,
      "these task ids are claimed by more than one issue. Keep the one that carries the task " +
        "and retitle the other so it no longer starts with the id:\n  " +
        twice.join("\n  "),
    ).toEqual([]);
  });

  it("a task carried elsewhere points at an issue that exists, and still needs the pointer", () => {
    const allTasks = new Set(
      documents.flatMap(({ path }) => parseBreakdown(path).tasks.map((task) => task.id)),
    );
    const wrong: string[] = [];
    for (const [id, { by }] of Object.entries(CARRIED_ELSEWHERE)) {
      if (!allTasks.has(id)) wrong.push(`${id}: no milestone document holds it any more`);
      if ((byKey.get(id) ?? []).length > 0) wrong.push(`${id}: it has its own issue now`);
      if ((byKey.get(by) ?? []).length !== 1) wrong.push(`${id}: ${by} has no single issue`);
    }
    expect(wrong).toEqual([]);
  });
});

describe("an issue is matched by its task id, not its title (#802 AC3)", () => {
  const issue = (iid: number, title: string) => ({ iid, title });
  const lookups = (issues: { iid: number; title: string }[]) => ({
    byKey: indexByKey(issues),
    byTitle: new Map(issues.map((each) => [each.title, each])),
  });

  it("🔴 finds a task renamed in its document — #647's case, which minted #766", () => {
    const { byKey, byTitle } = lookups([issue(647, "T30.78 — The retention report")]);
    const found = matchIssue(byKey, byTitle, "T30.78 — The retention report and the purge dry-run");
    expect(found.issue?.iid).toBe(647);
  });

  it("refuses to pick between two issues holding one id, and names both", () => {
    const { byKey, byTitle } = lookups([
      issue(647, "T30.78 — The retention report"),
      issue(766, "T30.78 — The retention report and the purge dry-run"),
    ]);
    const found = matchIssue(byKey, byTitle, "T30.78 — anything");
    expect(found.issue).toBeNull();
    expect(found.ambiguous?.map((each) => each.iid)).toEqual([647, 766]);
  });

  it("does not match a DIFFERENT task that merely shares a prefix", () => {
    const { byKey, byTitle } = lookups([issue(10, "T30.7 — Something else")]);
    expect(matchIssue(byKey, byTitle, "T30.78 — The retention report").issue).toBeNull();
  });

  it("falls back to the exact title for a title with no id, like an epic", () => {
    const epic = issue(29, "M30 — Endpoint QA & Performance");
    const { byKey, byTitle } = lookups([epic]);
    expect(matchIssue(byKey, byTitle, epic.title).issue?.iid).toBe(29);
    expect(matchIssue(byKey, byTitle, "M30 — Renamed").issue).toBeNull();
  });
});

/**
 * Every task's issue carries its document's acceptance criteria (#880).
 *
 * `/do-bundle` sends a lane to its ISSUE, and every Definition of Done says
 * "every acceptance criterion above verified by a named test". Where the issue
 * is short, the lane ships, ticks its DoD honestly, and the missing criteria are
 * never written — found in 2026-09 on seven M30 bundles, and on re-measuring, on
 * 69 issues across seventeen milestones: 62 whose criteria had fallen behind
 * their document and 7 generated with none at all.
 *
 * Not a generator defect: it parses every criterion of every task. A document
 * is BRIEFED after its issues exist, the briefing appends criteria, and nothing
 * refreshed the issue. So this compares the two, offline, through
 * `docs/issue-criteria.json` — each task issue's criteria as a digest, written
 * by `build-index.mjs` beside `docs/ISSUES.md`. Content, not counts: #614 had
 * four against four and different words.
 *
 * A document edit that changes criteria fails here until the issues follow:
 * `node scripts/gitlab/ac-drift.mjs --all --fix`, then `build-index.mjs`.
 */
describe("every task's issue carries its document's acceptance criteria (#880)", () => {
  const mirror = JSON.parse(readFileSync("docs/issue-criteria.json", "utf8")) as Record<
    string,
    { iid: number; count: number; digest: string | null }
  >;
  const documents = milestoneDocuments();

  const compared: { id: string; path: string; doc: string | null; issue: string | null }[] = [];
  for (const { path } of documents) {
    for (const [id, section] of sectionsOf(readFileSync(path, "utf8"))) {
      const held = mirror[id];
      if (!held || CARRIED_ELSEWHERE[id]) continue;
      compared.push({ id, path, doc: criteriaDigest(criteriaOf(section)), issue: held.digest });
    }
  }

  it("compares a real population — a mirror or a parser that went blind would pass below", () => {
    // Measured 2026-09-21: 495 task issues mirrored, 386 of them with a
    // document section, every document section with criteria.
    expect(Object.keys(mirror).length).toBeGreaterThan(440);
    expect(compared.length).toBeGreaterThan(345);
    expect(
      compared.filter((c) => c.doc === null),
      "a document section with no criteria",
    ).toEqual([]);
  });

  it("no issue has fallen behind its document", () => {
    const drifted = compared
      .filter((c) => c.doc !== c.issue)
      .map(
        (c) =>
          `  ${c.id} (#${mirror[c.id]!.iid}) — ${c.issue === null ? "no criteria on the issue" : "criteria differ"}   (${c.path})`,
      );
    expect(
      drifted,
      "these issues do not carry their document's acceptance criteria, so a lane working from " +
        "the issue would ship without them. Sync them (`node scripts/gitlab/ac-drift.mjs --all " +
        "--fix`, Node 22), then regenerate the mirror (`node scripts/gitlab/build-index.mjs`):\n" +
        drifted.join("\n"),
    ).toEqual([]);
  });
});

describe("criteriaOf — one reading for the document and the issue (#880)", () => {
  it("reads the document's bold field and the issue's heading alike", () => {
    const doc =
      "**Acceptance Criteria (AC):**\n\n1. One\n2. Two, which\n   wraps\n\n**Definition of Done:**";
    const issue = "## Acceptance Criteria\n\n1. One\n2. Two, which wraps\n\n## Definition of Done";
    expect(criteriaOf(doc)).toEqual(["One", "Two, which wraps"]);
    expect(criteriaDigest(criteriaOf(doc))).toBe(criteriaDigest(criteriaOf(issue)));
  });

  it("does not read a note under the list as part of the last criterion", () => {
    const synced = "## Acceptance Criteria\n\n1. One\n\n> Synced from the document.\n\n## Next";
    expect(criteriaOf(synced)).toEqual(["One"]);
  });

  it("tells a changed word from a match, and a missing section from an empty one", () => {
    expect(criteriaDigest(["Refused with 409"])).not.toBe(criteriaDigest(["Refused with 422"]));
    expect(criteriaOf("## Goal\n\nNo criteria here.")).toBeNull();
  });
});
