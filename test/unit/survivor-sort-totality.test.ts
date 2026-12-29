import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A query that decides what survives sorts on something total (#697).
 *
 * ## The defect, and why a behavioural test would have been worse than none
 *
 * `password-policy.ts` took the newest `reuseWindow` password hashes ordered by
 * `createdAt` alone, twice: once to decide whether a new password repeats an old
 * one, once to decide which rows the prune keeps. A password change writes a row
 * and prunes on the same instant, so two rows sharing a millisecond is the
 * ordinary case rather than the exotic one — and a tie leaves Postgres free to
 * return either order, and to return a DIFFERENT order to the two callers.
 *
 * It does not COMPEL it to. That is why this file is static. A behavioural test
 * would set up the tie, get the order it hoped for, and pass on the broken code
 * — a green that means nothing, which is the whole subject of this branch.
 *
 * ## The two halves are not equally serious
 *
 * The prune evicts a row it meant to keep: recoverable, and afterwards visible
 * as a history one short. The reuse check writes nothing and deletes nothing —
 * it answers a question — so a wrong answer leaves NO artefact, and no later
 * query can establish that it happened. The absence of the artefact is the
 * severity, and it is why `password-reuse.test.ts` exercises that decision
 * end-to-end rather than counting rows afterwards.
 *
 * ## The corpus is derived, and the classification is declared
 *
 * The files are computed: every non-generated file under `src/` that pairs
 * `deleteMany` with a `take:`. Inside them, every bounded selection — a
 * `findMany`/`findFirst` carrying a `take:` — is a site. Both are recomputed on
 * every run, so a new one CANNOT arrive unnoticed: an unclassified site fails
 * this file rather than passing quietly, which is the failure mode #688 was.
 *
 * What is declared is which RULE each site lives under, never the verdict. The
 * verdict is read out of the source: a site declared `total` is checked to sort
 * on a column that really is unique or monotonic, and one declared `contract`
 * is checked against `list-query.ts` still appending its tiebreaker.
 */

const REPO_ROOT = new URL("../../", import.meta.url).pathname;

/**
 * Columns an order may END on and be total, with why.
 *
 * 🔒 A column belongs here only if two rows in the SCOPE OF THE QUERY cannot
 * share it. `createdAt` never qualifies, however unlikely a collision looks:
 * that unlikeliness is exactly what #697 is.
 */
const TOTAL_COLUMNS: Record<string, string> = {
  id: "a cuid — unique by definition, and the reason the fix is one line",
  versionNumber:
    "a per-entry counter. Unique within the entry, which is the scope every query using " +
    "it is already narrowed to",
  relatedId:
    "the other half of a recommendation pair (M66 T66.3). `versionNumber`'s argument exactly: " +
    "unique within the entry by `@@unique([entryId, relatedId])`, and every query using it is " +
    "already narrowed to one entry \u2014 so within that scope it is as total as an id",
};

type Rule = "total" | "contract" | "not-a-selection";

/**
 * Which rule each bounded selection lives under. Keyed `<file>::<function>`.
 *
 * 🔒 An entry is a DECISION with a reason. `total` means the query decides what
 * survives or what dies and must therefore sort totally — the rule is enforced
 * against the source, not taken on trust. `contract` means the order comes from
 * a list contract, which appends its own tiebreaker for every list in the
 * application. `not-a-selection` means nothing is chosen by the order at all.
 */
const SITES: Record<string, { rule: Rule; why: string }> = {
  "src/services/seo/address-rules.ts::isLiveAddress": {
    rule: "not-a-selection",
    why: "#304: whether any page is at a path, a yes or no over the few entries that share its slug; the bound is a ceiling, and the file's delete takes a rule by id",
  },
  "src/services/seo/address-rules.ts::loadAddressRules": {
    rule: "total",
    why: "#304: which pattern rules an old address is tried against, the latest first; it ends on `id`, so two rules of one instant are always tried in one order",
  },
  "src/repositories/department/department.repository.ts::listDepartments": {
    rule: "contract",
    why: "a page of the operator's teams; the order is `departmentListContract`'s, and the deletes in the file never read it",
  },
  "src/repositories/department/department.repository.ts::listDepartmentMembers": {
    rule: "not-a-selection",
    why: "a page of one team's roster for the panel; the order (leads first, then by joining, then `userId`) only arranges the page, and the file's deletes remove rows by key",
  },
  "src/repositories/storage/storage-write.repository.ts::unsettledWritesBefore": {
    rule: "total",
    why:
      "#178. One batch of the hourly reconciliation, oldest first: the batch decides which " +
      "journaled objects are settled (and perhaps deleted) this run, so two writes in one " +
      "instant must not swap between runs. The order ends on `id`",
  },
  "src/services/auth/password-policy.ts::assertPasswordAcceptable": {
    rule: "total",
    why: "#697 itself: the reuse window. Decides whether a password is refused, and leaves no artefact either way",
  },
  "src/services/auth/password-policy.ts::acceptPassword": {
    rule: "total",
    why: "#697's other half: the prune keeps this many and deletes the rest",
  },
  "src/repositories/case/case-document.repository.ts::listPendingDocumentsPage": {
    rule: "total",
    why:
      "F-246. A page of the work queue: which documents an officer is shown on page two decides " +
      "which are seen at all, so two uploads in one instant must not swap places between " +
      "requests. The order ends on `id`",
  },
  "src/services/content/related-entries.service.ts::relatedEntriesFor": {
    rule: "total",
    why:
      "M66 T66.3. Takes the strongest `MAX_RELATED_PER_ENTRY` pairs for one entry, so a tie " +
      "decides which recommendation a reader is SHOWN and which is invisible \u2014 and the " +
      "precomputation applies the same cut, so an unstable order would also make the stored " +
      "table differ between two runs over identical data. `relatedId` is the tiebreaker in " +
      "both places, and it is unique within an entry by the pair's own unique index",
  },
  "src/repositories/notifications/broadcast.repository.ts::listBroadcastDeliveries": {
    rule: "not-a-selection",
    why:
      "A cursor page of what one broadcast did not deliver, to be read: the order keeps and " +
      "destroys nothing, and `cursorOrderBy` ends it on `id` so no row is skipped or repeated. " +
      "The file deletes rows only since a draft can be thrown away (#222), by its own id.",
  },
  "src/repositories/notifications/broadcast.repository.ts::pageUserIds": {
    rule: "total",
    why:
      "One page of an audience, walked by `id` from the last one read: ordered by the primary " +
      "key, so nobody is met twice or passed over. It selects people to write to and deletes nothing.",
  },
  "src/services/remarks/remark.service.ts::listRemarks": {
    rule: "contract",
    why:
      "A page of one record's notes, ordered by the list contract, which appends its own " +
      "tiebreaker. The file deletes rows only since a remark took its answers with it, and " +
      "that delete selects by id, not by an order.",
  },
  "src/services/content/saved-search.service.ts::listSavedSearches": {
    rule: "not-a-selection",
    why:
      "M66 T66.4. `take` is MAX_SAVED_SEARCHES_PER_USER \u2014 the same number the save path " +
      "refuses past \u2014 so it cannot truncate: a visitor physically cannot have more rows " +
      "than it fetches. It is a belt on a bound already enforced at write time, and nothing is " +
      "chosen by the order",
  },
  "src/services/content/visitor-salt.service.ts::pruneOldVisitorSalts": {
    rule: "total",
    why: "the site somebody already got right, and the precedent the fix follows",
  },
  "src/repositories/content/entry-version.repository.ts::pruneVersions": {
    rule: "total",
    why: "keeps the newest N versions of one entry and deletes the rest",
  },
  "src/services/seo/not-found.service.ts::evictIfOverCap": {
    rule: "total",
    why: "the mirror image — it selects VICTIMS rather than survivors, and a tie decides which of two equally-ranked paths is destroyed",
  },
  "src/repositories/content/entry-version.repository.ts::pageOf": {
    rule: "total",
    why: "a page of versions, which ends on `versionNumber` for the same reason the prune does. It was keyed on `listVersions` until #900 moved the bounded read into the helper that also counts it — the pin follows the `take:`, not the exported name",
  },
  "src/repositories/geo/division.repository.ts::listDivisionsPage": {
    rule: "not-a-selection",
    why: "F-325 put a translation delete beside it. A page of the place tree for the panel; the order only arranges the page, and the file's delete removes one place by id",
  },
  "src/repositories/notifications/user-notification.repository.ts::listUserNotificationsPage": {
    rule: "contract",
    why: "the caller's own inbox, paged. Nothing is chosen for deletion by this order",
  },
  "src/repositories/notifications/user-notification.repository.ts::listUserNotifications": {
    rule: "contract",
    why: "the newest few for a widget; a tie changes which of two simultaneous notifications is shown, and deletes nothing",
  },
  "src/services/security/ip-block.service.ts::listIpBlocks": {
    rule: "contract",
    why: "an operator's paged read of the blocks. The file deletes abuse counters when a block is made or lifted, and nothing there is chosen by this order",
  },
  "src/repositories/helpdesk/ban.repository.ts::listOrganizationBans": {
    rule: "contract",
    why: "an operator's paged read of the organisation's visitor bans; its `orderBy` is `banListContract`'s, tiebreaker appended by `list-query.ts`. The file's one delete lifts a single ban by its id, which no order decides",
  },
  "src/repositories/security/login-attempt.repository.ts::listLoginAttempts": {
    rule: "contract",
    why: "an operator's paged read of the sign-in history",
  },
  "src/services/authz/role-admin.service.ts::listRolesForAdmin": {
    rule: "contract",
    why: "a list contract's own `orderBy`, tiebreaker appended by `list-query.ts`",
  },
  "src/services/labels/label.service.ts::listLabels": {
    rule: "contract",
    why: "the same, through `labelListContract`",
  },
  "src/services/seo/short-link.service.ts::listShortLinks": {
    rule: "contract",
    why: "the short-link list, through `shortLinkListContract`. The file deletes since #1124 only to consume a retired key's claim, by its key, which no order decides",
  },
  "src/services/seo/not-found.service.ts::listNotFoundPaths": {
    rule: "contract",
    why: "the same, through `notFoundListContract` — and note the eviction above it is NOT a list and gets the strict rule",
  },
  "src/services/membership/grant.service.ts::listSubscriptionsFor": {
    rule: "not-a-selection",
    why: "a capped report of at most 200 subscriptions. A tie changes which two neighbouring rows swap places on a screen; nothing is kept or destroyed by it, and the cap is a guard against a runaway read rather than a policy window",
  },
  "src/services/invoice/render.service.ts::sweepExpiredRenders": {
    rule: "not-a-selection",
    why:
      "a batch of the sweep. Every row it can read is past retention and is to go, so a tie only " +
      "decides which run deletes it; the next run takes what this one left",
  },
  "src/repositories/export/export-schedule.repository.ts::listDueExportSchedules": {
    rule: "not-a-selection",
    why:
      "a batch of the due-schedule sweep. A tie only decides which tick claims a schedule; the " +
      "next tick takes the rest, and the file deletes only an unqueued claim by its own id (F-565)",
  },
  "src/services/retention/registry.ts::retentionDryRun": {
    rule: "not-a-selection",
    why: "the DRY RUN's sample of the most overdue rows, for an operator report. The sweep that actually deletes is driven by `where`, not by this order, so a tie changes which ids appear in a preview",
  },
};

/** Every non-generated `.ts` file under `src/`. */
function sourceFiles(dir = join(REPO_ROOT, "src")): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "generated" ? [] : sourceFiles(path);
    return entry.isFile() && entry.name.endsWith(".ts") ? [path] : [];
  });
}

/** The balanced `(...)` argument text starting at `open`. */
function callArguments(source: string, open: number): string {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === "(") depth += 1;
    else if (source[index] === ")") {
      depth -= 1;
      if (depth === 0) return source.slice(open, index + 1);
    }
  }
  return source.slice(open);
}

/** The nearest `function <name>` above `offset` — the site's readable address. */
function enclosingFunction(source: string, offset: number): string {
  const before = source.slice(0, offset);
  const matches = [...before.matchAll(/function\s+([A-Za-z0-9_]+)\s*[(<]/g)];
  return matches.at(-1)?.[1] ?? "(top level)";
}

interface Site {
  key: string;
  file: string;
  line: number;
  orderBy: string;
}

/**
 * Every bounded selection in the corpus.
 *
 * The corpus is the files pairing `deleteMany` with `take:` — the ones that
 * both bound a read and destroy rows, which is the shape #697 is about. A file
 * that only pages is not in scope here; `list-query.ts` answers for those, and
 * the `contract` sites below are checked against that answer.
 */
function boundedSelections(): { corpus: string[]; sites: Site[] } {
  const corpus = sourceFiles().filter((path) => {
    const source = readFileSync(path, "utf8");
    return source.includes("deleteMany") && source.includes("take:");
  });
  const sites: Site[] = [];
  for (const path of corpus) {
    const source = readFileSync(path, "utf8");
    const file = path.slice(REPO_ROOT.length);
    for (const match of source.matchAll(/\.(findMany|findFirst|findFirstOrThrow)\(/g)) {
      const open = match.index! + match[0].length - 1;
      const body = callArguments(source, open);
      if (!/\btake:/.test(body)) continue;
      const line = source.slice(0, match.index).split("\n").length;
      sites.push({
        key: `${file}::${enclosingFunction(source, match.index!)}`,
        file,
        line,
        orderBy: orderByValue(body),
      });
    }
  }
  return { corpus: corpus.map((path) => path.slice(REPO_ROOT.length)), sites };
}

/**
 * The `orderBy:` VALUE, by balanced brackets rather than by indentation.
 *
 * A line-shaped regex reached past the end of the value and into the next
 * property — `select: { hash: true }` made a password history look as though it
 * sorted on `hash` — which is a scan silently measuring the wrong thing, the
 * defect one level down from the one this file is about. Found by disbelieving
 * an offender list that named a site nobody had touched.
 */
function orderByValue(body: string): string {
  const at = body.indexOf("orderBy:");
  if (at === -1) return "";
  let index = at + "orderBy:".length;
  while (index < body.length && /\s/.test(body[index]!)) index += 1;
  const open = body[index];
  if (open !== "[" && open !== "{") {
    return (
      body
        .slice(index)
        .match(/^[^,\n]*/)?.[0]
        ?.trim() ?? ""
    );
  }
  const close = open === "[" ? "]" : "}";
  let depth = 0;
  for (let end = index; end < body.length; end += 1) {
    if (body[end] === open) depth += 1;
    else if (body[end] === close) {
      depth -= 1;
      if (depth === 0) return body.slice(index, end + 1);
    }
  }
  return body.slice(index);
}

/** Resolve `orderBy: NEWEST_FIRST` to the constant's own text. */
function resolveOrder(site: Site): string {
  if (!/^[A-Z][A-Z0-9_]*,?$/.test(site.orderBy)) return site.orderBy;
  const name = site.orderBy.replace(/,$/, "");
  const source = readFileSync(join(REPO_ROOT, site.file), "utf8");
  return source.match(new RegExp(String.raw`const ${name}\s*=\s*([\s\S]*?);`))?.[1] ?? site.orderBy;
}

/** The column an order ENDS on — the only one that can make it total. */
function lastKey(order: string): string | null {
  const keys = [...order.matchAll(/\{\s*([A-Za-z0-9_]+)\s*:/g)].map((m) => m[1]!);
  return keys.at(-1) ?? null;
}

describe("a query that decides what survives sorts on something total (#697)", () => {
  const { corpus, sites } = boundedSelections();

  // --- the corpus, before any verdict ---------------------------------------

  it("🔒 the scan found the corpus and the sites inside it", () => {
    // Not pinned numbers: a relationship. If the scan stopped matching, every
    // rule below would pass over nothing — which is exactly how a fail-closed
    // guard reports success on an empty world.
    expect(
      corpus.length,
      "no file pairs `deleteMany` with `take:` — the scan is broken",
    ).toBeGreaterThan(10);
    expect(sites.length, "no bounded selection found in any of them").toBeGreaterThan(10);
    const unreadable = sites.filter(
      (site) => site.orderBy === "" && SITES[site.key]?.rule === "total",
    );
    expect(
      unreadable.map((site) => `${site.file}:${site.line}`),
      "these sites are declared `total` and the scan could not read an `orderBy` out of them at " +
        "all. A site whose order cannot be read is one this file is not checking:\n  " +
        unreadable.map((site) => `${site.file}:${site.line}`).join("\n  "),
    ).toEqual([]);
  });

  it("🔒 every bounded selection has been classified", () => {
    const unclassified = sites
      .filter((site) => !(site.key in SITES))
      .map((site) => `${site.key}  [${site.file}:${site.line}]`);
    expect(
      [...new Set(unclassified)],
      "a query bounds a read with `take:` in a file that also deletes rows, and nobody has said " +
        "which rule it lives under. Add it to SITES with a reason — `total` if the order decides " +
        "what is kept or destroyed:\n  " +
        [...new Set(unclassified)].join("\n  "),
    ).toEqual([]);
  });

  it("🔒 no classification outlives the site it names", () => {
    const found = new Set(sites.map((site) => site.key));
    const stale = Object.keys(SITES).filter((key) => !found.has(key));
    expect(stale, "classified and no longer present — a stale entry classifies nothing").toEqual(
      [],
    );
  });

  it("🔒 every classification gives a reason", () => {
    for (const [key, entry] of Object.entries(SITES)) {
      expect(entry.why.length, `${key} needs a written reason`).toBeGreaterThan(30);
    }
  });

  // --- the verdict, read out of the source -----------------------------------

  it("🔒 every survivor- or victim-selecting query ends on a total column", () => {
    const offenders: string[] = [];
    for (const site of sites) {
      if (SITES[site.key]?.rule !== "total") continue;
      const key = lastKey(resolveOrder(site));
      if (key === null || TOTAL_COLUMNS[key] === undefined) {
        offenders.push(`${site.file}:${site.line} ends on \`${key ?? "nothing"}\``);
      }
    }
    expect(
      offenders,
      "these queries decide which rows are kept or destroyed and their order is not total, so a " +
        "tie leaves the choice to the query plan. End the sort on " +
        `${Object.keys(TOTAL_COLUMNS).join(" or ")}:\n  ` +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("🔒 the `contract` sites still inherit a tiebreaker from `list-query.ts`", () => {
    // Six sites are excused because the list contract appends its tiebreaker to
    // every order it builds. That excuse is only as good as the line that does
    // it, so the line is asserted here rather than trusted: delete it and the
    // six become unguarded, silently, from this file's point of view.
    const listQuery = readFileSync(join(REPO_ROOT, "src/utils/list-query.ts"), "utf8");
    expect(listQuery).toContain('const tiebreaker = def.tiebreaker ?? "id"');
    expect(listQuery).toMatch(/if \(!columns\.includes\(tiebreaker\)\) orderBy\.push/);
    expect(
      Object.values(SITES).filter((entry) => entry.rule === "contract").length,
    ).toBeGreaterThan(0);
  });
});
