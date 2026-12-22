import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { functionBlocks } from "./function-blocks.js";

/**
 * A role looked up by an id the caller supplied is read with its LEVEL, and the
 * function that writes it runs the rank guard (W2.4, after #965 and #978).
 *
 * ## Why a registry and not three fixes
 *
 * Three escalations in this wave were the same two lines of code:
 *
 * ```ts
 * const role = await prisma.role.findUnique({ where: { id }, select: { id: true } });
 * if (!role) throw new NotFoundError(…);
 * ```
 *
 * — a query that proves the row exists and returns **nothing an authorisation
 * could be decided from** — followed by a write that assigns it. `deleteRole`'s
 * `?reassignTo=` (#965), `changeMemberRole` (#978) and the invitation's
 * `assertRoleExists` all read exactly that, and the third was found by this
 * rule rather than by an issue.
 *
 * `select: { id: true }` on a caller-supplied role id is the tell, and it is
 * greppable. Everything below is the two halves of that sentence made
 * mechanical.
 *
 * ## The measurement
 *
 * Arguments are **balance-scanned** to the call's own closing parenthesis, not
 * read through a fixed window or up to the next landmark. A window terminated
 * by distance attributes a neighbour's property to the thing being measured —
 * which cost #1053 seven rows and this repository a day.
 */

const SRC = "src";

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      // Prisma's own client is generated and declares every model's `findX`
      // signature; it is not code anybody wrote and not code anybody can fix.
      if (path.includes("generated")) continue;
      walk(path, out);
    } else if (path.endsWith(".ts")) out.push(path);
  }
  return out;
}

const FILES = walk(SRC);

/** The argument list of the call whose `(` sits at `open`, balance-scanned. */
function argumentsOf(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "(") depth += 1;
    else if (source[i] === ")") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  return "";
}

const lineOf = (source: string, index: number) => source.slice(0, index).split("\n").length;

/**
 * The module's function blocks with their exact offsets.
 *
 * `functionBlocks` returns contiguous slices running from its first match to the
 * end of the file, so the first block's offset is the file's length minus the
 * total length of the blocks. Derived that way rather than with
 * `source.indexOf(block.source)`, which finds the FIRST copy of a body and is
 * wrong for the two functions in this repository that are textually identical.
 */
function spansOf(source: string): { name: string; start: number; end: number }[] {
  const blocks = functionBlocks(source);
  let at = source.length - blocks.reduce((n, b) => n + b.source.length, 0);
  return blocks.map((b) => {
    const start = at;
    at += b.source.length;
    return { name: b.name, start, end: at };
  });
}

interface Site {
  /**
   * The site's IDENTITY — `file::function::model.op#NofM`. See the note above
   * `LEVEL_NOT_NEEDED` for why it is not a line number.
   */
  key: string;
  /** Where it sits right now. For the failure MESSAGE only, never for a key. */
  at: string;
  /** The enclosing function's name, already resolved. */
  fn: string;
  body: string;
}

function sites(pattern: RegExp): Site[] {
  const found: Site[] = [];
  for (const file of FILES) {
    const source = readFileSync(file, "utf8");
    const spans = spansOf(source);
    const raw: { group: string; at: string; fn: string; body: string }[] = [];
    for (const match of source.matchAll(pattern)) {
      const open = match.index + match[0].length - 1;
      const fn =
        spans.find((s) => match.index >= s.start && match.index < s.end)?.name ?? "<module>";
      // The receiver is dropped: `prisma` versus `tx` is a question about the
      // transaction this runs in, not about which site this is, and moving a
      // call into a transaction should not read as a new site here.
      const call = match[0].replace(/\s*\($/, "").replace(/^(?:prisma|tx|client)\./, "");
      raw.push({
        group: `${file}::${fn}::${call}`,
        at: `${file}:${lineOf(source, match.index)}`,
        fn,
        body: argumentsOf(source, open),
      });
    }
    const total = new Map<string, number>();
    for (const r of raw) total.set(r.group, (total.get(r.group) ?? 0) + 1);
    const seen = new Map<string, number>();
    for (const r of raw) {
      const n = (seen.get(r.group) ?? 0) + 1;
      seen.set(r.group, n);
      found.push({
        key: `${r.group}#${n}of${total.get(r.group)}`,
        at: r.at,
        fn: r.fn,
        body: r.body,
      });
    }
  }
  return found;
}

// ---------------------------------------------------------------------------

/**
 * Role reads that do NOT need the level, each with the reason.
 *
 * ## 🔴 Why the key is not a line number any more (#1084)
 *
 * It was `file:line`, and the reason given was that the brittleness was the
 * point: *a moved read is a read worth looking at again.* The intent is right.
 * The instrument was not — a line number is a property of everything ABOVE the
 * site, not of the site, so it fires on any edit earlier in the file and stays
 * silent for the one thing it was meant to catch. It cost two gate cycles in
 * two days; the second time, a comment added to `revokeInvitation` renumbered a
 * pinned write in `acceptInvitation`, a different function entirely.
 *
 * That failure is indistinguishable from a real one, and the fix for both looks
 * identical from the terminal — renumber and move on. A check that trains its
 * reader to stop reading is worse than no check.
 *
 * The key is now `file::function::model.op#NofM`, and it keeps the intent while
 * dropping the accident:
 *
 *  - an unrelated edit anywhere else in the file leaves it alone;
 *  - the read moving to a DIFFERENT function changes it, which is what "a moved
 *    read is worth looking at again" actually meant;
 *  - two reads in one function stay distinct, so an exemption for one does not
 *    cover the other. That is not hypothetical — `deleteRoleForAdmin` has two
 *    `role.findUnique` calls, and keying by function name alone (the obvious
 *    alternative, and the one the issue proposed) would merge them. It is the
 *    tenancy registry's incident, live in this file.
 *
 * ## Why `NofM` and not a bare ordinal
 *
 * `#1` alone leaves a hole: delete the first of two and the survivor becomes
 * `#1` and silently inherits the dead read's exemption. Carrying the group SIZE
 * closes it — the survivor becomes `#1of1`, the pinned `#1of2` no longer
 * resolves, and the staleness check below says so. A third sibling appearing
 * renumbers the whole group to `of3`, which is loud and correct: a new role read
 * in that function is exactly what this registry exists to notice.
 */
const LEVEL_NOT_NEEDED: Readonly<Record<string, string>> = {
  "src/services/authz/reference-data.ts::bustChangedRoles::role.findMany#1of1":
    "the ids of the system roles a sync just changed, so their holders' cached capabilities can " +
    "be busted (M71 T71.4). Nobody is assigned anything and no actor is acting; the answer is a " +
    "list of whose cache to drop.",
  "src/repositories/authz/role.repository.ts::existingRoleIds::role.findMany#1of1":
    "resolves a user's own grants for the capability cache. The id comes from the session, not " +
    "from the request body, and nothing is assigned — the answer is a capability set.",
  "src/services/authz/role-admin.service.ts::listRolesForAdmin::role.findMany#1of1":
    "the role LIST. Every row is returned to a reader; no row is acted on, so there is nothing " +
    "to outrank.",
  "src/services/authz/role-admin.service.ts::getRoleForAdmin::role.findUnique#1of1":
    "reading one role for display. `ROLE_SELECT` carries `level` to the client as a field; the " +
    "guard belongs on the writes below, which have it.",
  "src/services/authz/role-admin.service.ts::createRoleForAdmin::role.findUnique#1of1":
    "a uniqueness probe on the KEY during creation — it answers 'is this key taken', and the " +
    "role it finds is never assigned to anybody. `createRoleForAdmin` runs `assertOutranks` on " +
    "the level being created, one line down.",
  "src/services/authz/role-admin.service.ts::assertRolesExist::role.findMany#1of1":
    "`assertRolesExist` — a validation pass over ids bound for `visibleToRoleIds`, which " +
    "restricts CONTENT rather than granting anything. Its caller is the entry writer.",
  "src/services/features/feature-flags.service.ts::anyAdminRoleRequiresTwoFactor::role.findMany#1of1":
    "reads which roles a feature is limited to. A feature flag is not a grant and the ids are " +
    "the instance's own configuration, not a caller's choice.",
};

describe("a role read for an assignment carries its level (#965, #978)", () => {
  const ROLE_READ = /\b(?:prisma|tx|client)\.role\.(?:findUnique|findFirst|findMany)\s*\(/g;

  it("every role read either selects `level` or names why it need not", () => {
    const offenders = sites(ROLE_READ)
      .filter((site) => !/\blevel\s*:\s*true\b/.test(site.body))
      .filter((site) => !(site.key in LEVEL_NOT_NEEDED));

    expect(
      // The line comes with the offender because a key is for matching and a
      // line is for walking to. Reporting only the key would make the reader
      // grep for it; reporting only the line would put the brittle thing back.
      offenders.map((o) => `${o.key}   (${o.at})`),
      "A role read without `level` cannot feed `assertOutranks`. Add `level: true` to the " +
        "select, or add the read to LEVEL_NOT_NEEDED with the reason it grants nothing.",
    ).toEqual([]);
  });

  it("the exemptions are real reads, so a read that MOVED is re-examined", () => {
    const present = new Set(sites(ROLE_READ).map((s) => s.key));
    const stale = Object.keys(LEVEL_NOT_NEEDED).filter((key) => !present.has(key));
    expect(
      stale,
      "These exemptions no longer point at a role read. The key is " +
        "`file::function::model.op#NofM`, so this fires when the read moved to another function, " +
        "was deleted, or gained a sibling in the same function — and NOT when something above it " +
        "shifted a line. Re-read the site and re-argue the exemption; do not just repoint the key.",
    ).toEqual([]);
  });

  it("every exempted key names exactly one function in its file", () => {
    // 🔴 The key's own precondition, and not vacuous: 53 files in `src/` have
    // two blocks sharing a name (`validate`, `run`, `apply` — object-literal
    // callbacks handed to a factory). None is a file pinned here, and if one
    // ever becomes one, two sites merge into a single group and an exemption
    // for one silently covers the other. That is the tenancy registry's
    // incident, and this is the cheap thing that refuses to let it recur.
    const ambiguous: string[] = [];
    for (const key of [
      ...Object.keys(LEVEL_NOT_NEEDED),
      ...ASSIGNS_A_ROLE,
      ...Object.keys(NO_ACTOR),
    ]) {
      const [file, fn] = key.split("::");
      const named = functionBlocks(readFileSync(file!, "utf8")).filter((b) => b.name === fn);
      if (named.length !== 1) ambiguous.push(`${key} → ${named.length} blocks named ${fn}`);
    }
    expect(
      ambiguous,
      "A pinned key names a function that is not unique in its file, so the sites inside it " +
        "cannot be told apart and one exemption would cover both. Rename one, or key this " +
        "registry on something narrower than the function.",
    ).toEqual([]);
  });

  it("every exemption carries a reason long enough to be one", () => {
    for (const [where, reason] of Object.entries(LEVEL_NOT_NEEDED)) {
      expect.soft(reason.length, `${where} needs a real reason`).toBeGreaterThan(60);
    }
  });
});

// ---------------------------------------------------------------------------

/**
 * Functions that put a role onto somebody.
 *
 * Derived, then compared against a pinned list — the Wave 1 rule that a pinned
 * count must record its MEMBERS. A new assigning function therefore fails this
 * registry instead of being admitted by a number that still matches.
 */
const ASSIGNS_A_ROLE: readonly string[] = [
  // 🔴 The third line used to read `extendRoleAssignment`, and there is no such
  // function — the block is `setRoleAssignmentExpiry`. A line number carries no
  // name, so the comment beside it was free to drift and did. The key carries
  // the name now, which is one fewer thing that can be quietly wrong.
  "src/services/authz/role-admin.service.ts::deleteRoleForAdmin::roleAssignment.createMany#1of1", // the reassignment (#965)
  "src/services/authz/role-admin.service.ts::deleteRoleForAdmin::membership.updateMany#1of1", // the same reassignment, for the members of organisations (F-302)
  "src/services/authz/role-admin.service.ts::setUserRoles::roleAssignment.createMany#1of1",
  "src/services/authz/role-admin.service.ts::setRoleAssignmentExpiry::roleAssignment.update#1of1",
  "src/services/organization/invitation.service.ts::acceptInvitation::membership.upsert#1of1", // carries the minted roleId
  "src/services/organization/membership-admin.service.ts::updateMember::membership.update#1of1", // (#978)
];

/**
 * Writes that put a role onto somebody with NO actor to outrank (M71 T71.6).
 *
 * The rank guard asks whether the person acting outranks the role. Bootstrap
 * has no such person: the instance has no administrator yet, and the roles
 * are the two D71.5 gives the first owner and the install tier. That makes the
 * exemption exactly as safe as the site is unreachable from a request, so it
 * is checked rather than trusted: nothing outside the install tooling may
 * import the file, directly or through anything else (the test below).
 *
 * The install tooling is `src/data/` and, since T71.8, `src/recipes/`: a demo
 * recipe's accounts have no actor either, and the recipe engine stands in for
 * the rank check by refusing any role at `super_admin`'s level or above
 * (`src/recipes/role-ceiling.ts`). Since M76 D76.9 a recipe kind is part of
 * every composition, the app's included, so the engine holds the grant and
 * hands it to a demonstration kind through the step's context: the kind
 * imports nothing that writes a role, and this walk is what says so. Since
 * M74 T74.6 it is also the `quarkino` command, `src/cli.ts` and `src/cli/`,
 * which moved there from `scripts/`: a process an operator runs, which no
 * request reaches. The walk goes on through the tooling, so a route that
 * imported the command would still be named.
 */
const INSTALL_TOOLING = ["src/data/", "src/recipes/", "src/cli/", "src/cli.ts"];

const NO_ACTOR: Readonly<Record<string, string>> = {
  "src/data/bootstrap/accounts.ts::grantSystemRoles::roleAssignment.createMany#1of1":
    "gives the first owner `super_admin`, and the developer tier `developer`, once per instance " +
    "— under the lock that refuses a second bootstrap. Nobody holds a role yet to outrank them. " +
    "A demo recipe's account takes a system role through it too: the recipe engine grants it, " +
    "to the account the step created and below `super_admin` only.",
  "src/data/bootstrap/accounts.ts::grantSystemRoles::roleAssignment.update#1of1":
    "makes a grant the first owner already held permanent, at the same bootstrap. A lapsing " +
    "`super_admin` on the only administrator would lock the instance with nobody to grant it.",
};

/**
 * Where each write's rank guard lives.
 *
 * Normally the enclosing function, and the check below insists on it. The one
 * DELEGATION is the invitation, and it is recorded rather than waved through:
 * an invitation's rank is checked when the token is MINTED, because the actor
 * at acceptance is the invitee, and asking them to outrank the role they are
 * being given is not a question that means anything.
 *
 * Wave 1's registry learned this the expensive way — three exemptions in a row,
 * each pointing at the next, and the delegation lived in an EDGE that every
 * node-inspecting instrument was blind to. So a delegation here names the
 * function that actually runs the guard, and the test reads THAT function.
 */
const GUARD_DELEGATED_TO: Readonly<Record<string, string>> = {
  "src/services/organization/invitation.service.ts::acceptInvitation::membership.upsert#1of1":
    "assertRoleGrantable",
};

/**
 * Every rank-guard call in the function that guards each write, with the reason
 * that call is there — one string per call.
 *
 * ## 🔴 Why a COUNT and not a presence test (#1085)
 *
 * This clause used to be `guardIn.includes("assertOutranks(")`, which answers
 * *"does this function call the guard at all"*. Three of the five functions call
 * it **twice**, for two different roles — and removing one of the pair left the
 * whole registry green. That was measured, not feared: it is how the sabotage
 * for #1084's AC4 first came back with nothing.
 *
 * The pairs are not belt-and-braces, and two of the functions say so in their
 * own comments:
 *
 *  - granting a role above the actor is the obvious escalation, and **stripping**
 *    one is the quiet one — a level-40 operator who can remove a super-admin's
 *    role is then the most powerful account left standing (T33.1d, #978);
 *  - `deleteRoleForAdmin`'s second call **is** #965: reassigning IS assigning,
 *    and `?reassignTo=` reached that write without a guard.
 *
 * So dropping the first call is an escalation and dropping the second is a
 * takeover, and a presence test cannot tell either of them from healthy code.
 *
 * A reason per call rather than a number, for the reason the rest of this file
 * pins MEMBERS: `2` says nothing about which two, and a guard deleted plus a
 * guard added cancel out in a total.
 */
const RANK_GUARDS: Readonly<Record<string, readonly string[]>> = {
  "src/services/authz/role-admin.service.ts::deleteRoleForAdmin::membership.updateMany#1of1": [
    "the role being DELETED — an operator may not remove a role that outranks them, which is the " +
      "ordinary rank rule applied to the object of the call.",
    "the role holders are REASSIGNED ONTO. The members of organisations move with the people " +
      "holding the role directly (F-302), under the same check as the move above it.",
  ],
  "src/services/authz/role-admin.service.ts::deleteRoleForAdmin::roleAssignment.createMany#1of1": [
    "the role being DELETED — an operator may not remove a role that outranks them, which is the " +
      "ordinary rank rule applied to the object of the call.",
    "the role holders are REASSIGNED ONTO (#965). Reassigning is assigning, and reaching this " +
      "write through the deletion's `?reassignTo=` query string reached it without a guard: the " +
      "role being deleted was checked against the actor's rank and the destination was not.",
  ],
  "src/services/authz/role-admin.service.ts::setUserRoles::roleAssignment.createMany#1of1": [
    "every role being GRANTED — the obvious escalation, guarded on this path since T33.1d and the " +
      "reason the guard exists at all.",
    "every role being REMOVED — the quiet one. A level-40 operator who can strip a super-admin's " +
      "role is then the most powerful account left standing, and nothing about the request looks " +
      "like an escalation.",
  ],
  "src/services/authz/role-admin.service.ts::setRoleAssignmentExpiry::roleAssignment.update#1of1": [
    "the role whose assignment is having its expiry moved. Extending a grant is granting it for " +
      "longer, so it owes the same rank check as making it did.",
  ],
  "src/services/organization/invitation.service.ts::acceptInvitation::membership.upsert#1of1": [
    "the role the invitation MINTS, checked in `assertRoleGrantable` at mint time rather than at " +
      "acceptance — the actor at acceptance is the invitee, and asking them to outrank the role " +
      "they are being given is not a question that means anything.",
  ],
  "src/services/organization/membership-admin.service.ts::updateMember::membership.update#1of1": [
    "the role being GRANTED to the member — the same escalation `setUserRoles` guards, reached " +
      "through the organisation's membership surface instead (#978).",
    "the role being TAKEN AWAY — stripping the organisation's only super-admin leaves the " +
      "level-40 operator as the most powerful account in the company, which is a takeover " +
      "wearing the clothes of an ordinary role change (T33.1d).",
  ],
};

describe("a write that assigns a role is guarded by rank", () => {
  const ASSIGNMENT_WRITE =
    /\b(?:prisma|tx)\.roleAssignment\.(?:create|createMany|update|updateMany|upsert)\s*\(/g;
  const MEMBERSHIP_WRITE = /\b(?:prisma|tx)\.membership\.(?:create|update|updateMany|upsert)\s*\(/g;

  function assigningSites(): string[] {
    const assignments = sites(ASSIGNMENT_WRITE).map((s) => s.key);
    const memberships = sites(MEMBERSHIP_WRITE)
      .filter((s) => /\broleId\b/.test(s.body))
      .map((s) => s.key);
    return [...assignments, ...memberships].sort();
  }

  it("the derived population is exactly the pinned one", () => {
    // 🔴 The assertion a pinned NUMBER cannot make. A new write that puts a role
    // onto somebody has to arrive here and be argued for, which is the only
    // moment anybody will think about its rank guard.
    expect(assigningSites()).toEqual([...ASSIGNS_A_ROLE, ...Object.keys(NO_ACTOR)].sort());
  });

  it("a write with no actor is reachable from no request (M71 T71.6)", () => {
    // Every relative import in `src/`, reversed: who imports whom. A bare
    // `import "./x.js"` counts too: it runs the file as surely as a named one.
    const importers = new Map<string, Set<string>>();
    const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)["'](\.[^"']+)["']/gm;
    for (const file of FILES) {
      for (const match of readFileSync(file, "utf8").matchAll(SPECIFIER)) {
        const target = join(dirname(file), match[1]!).replace(/\.js$/, ".ts");
        if (!importers.has(target)) importers.set(target, new Set());
        importers.get(target)!.add(file);
      }
    }
    const reached: string[] = [];
    for (const site of Object.keys(NO_ACTOR)) {
      const start = site.split("::")[0]!;
      expect.soft(FILES, `${site}: no such file`).toContain(start);
      const seen = new Set([start]);
      const queue = [start];
      while (queue.length > 0) {
        for (const importer of importers.get(queue.shift()!) ?? []) {
          if (seen.has(importer)) continue;
          seen.add(importer);
          queue.push(importer);
          if (!INSTALL_TOOLING.some((root) => importer.startsWith(root))) {
            reached.push(`${site}  ← ${importer}`);
          }
        }
      }
    }
    expect(
      reached,
      "An assignment with no rank guard is now importable from outside the install tooling. If a " +
        "request can reach it, it assigns roles to whoever triggers it; route that path through " +
        "`role-admin.service.ts`, whose guards have an actor to ask.",
    ).toEqual([]);
    for (const [site, reason] of Object.entries(NO_ACTOR)) {
      expect.soft(reason.length, `${site} needs a real reason`).toBeGreaterThan(60);
    }
    // Reach: the scan does see imports, or the list above is empty for nothing.
    expect(importers.get("src/data/reference/sync.ts")?.size ?? 0).toBeGreaterThan(0);
  });

  it("every pinned write declares the rank-guard calls that protect it (#1085)", () => {
    // Both directions, like everything else here: a new assigning write has to
    // arrive with its guards named, and a declaration must not outlive the write
    // it was written for.
    expect(
      Object.keys(RANK_GUARDS).sort(),
      "RANK_GUARDS and ASSIGNS_A_ROLE describe the same five writes and are keyed the same way. " +
        "A write here that is not pinned there is a declaration about nothing; a write pinned " +
        "there and missing here assigns a role with no stated guard.",
    ).toEqual([...ASSIGNS_A_ROLE].sort());
  });

  it("each write's guarding function runs EXACTLY the calls it declares (#1085)", () => {
    const wrong: string[] = [];
    for (const site of ASSIGNS_A_ROLE) {
      // 🔴 The owner is READ OFF THE KEY. It used to be recovered by walking the
      // blocks backwards from a byte offset derived from the line, matched with
      // `source.indexOf(block.source)` — which returns the FIRST copy of a body,
      // so in any file with two textually identical functions it attributed the
      // write to the wrong one. The key already knows the answer.
      const [file, fn] = site.split("::");
      const blocks = functionBlocks(readFileSync(file!, "utf8"));
      const owner = blocks.find((b) => b.name === fn);
      expect.soft(owner, `${site}: no function called ${fn} in ${file}`).toBeDefined();
      if (!owner) continue;

      // A delegation moves the COUNT too, not just the presence: what is
      // measured is the function that actually runs the guard.
      const delegate = GUARD_DELEGATED_TO[site];
      const guardIn = delegate ? blocks.find((b) => b.name === delegate)?.source : owner.source;
      const declared = RANK_GUARDS[site] ?? [];
      const actual = (guardIn?.match(/assertOutranks\(/g) ?? []).length;
      if (actual !== declared.length) {
        wrong.push(
          `${delegate ?? fn} runs assertOutranks ${actual}×, declared ${declared.length}×   (${site})`,
        );
      }
    }
    expect(
      wrong,
      "A guarding function's rank-guard calls no longer match what RANK_GUARDS declares:\n\n" +
        `${wrong.map((w) => `  ${w}`).join("\n")}\n\n` +
        "FEWER than declared — a guard was DELETED. Three of these functions guard two roles, the " +
        "one being granted and the one being taken away, and the code around them looks identical " +
        "either way. Read the reason on file for the call that went missing before concluding it " +
        "was redundant.\n" +
        "MORE than declared — a guard was ADDED. Write the line in RANK_GUARDS saying what it " +
        "protects, so the next person to tidy it away has to read why it is there.",
    ).toEqual([]);
  });

  it("no pinned write declares ZERO guards, and every reason is one", () => {
    // 🔴 The cheapest way to make the clause above green is to declare `[]`,
    // which turns a missing guard into a documented one. Every write on this
    // list runs at least one call — delegation included, where the count is
    // measured in the delegate. That is what being on the list means.
    const unguarded = Object.entries(RANK_GUARDS)
      .filter(([, reasons]) => reasons.length === 0)
      .map(([key]) => key);
    expect(
      unguarded,
      `A pinned assigning write declaring no rank guard at all:\n\n  ${unguarded.join("\n  ")}\n`,
    ).toEqual([]);

    for (const [site, reasons] of Object.entries(RANK_GUARDS)) {
      reasons.forEach((reason, i) => {
        expect
          .soft(
            reason.length,
            `${site} call ${i + 1}: "${reason}" — a reason that short excuses the wrong thing`,
          )
          .toBeGreaterThan(60);
      });
    }
  });

  it("every delegation is keyed on a write this registry actually pins", () => {
    // 🔴 The two lists are edited together or not at all, and nothing used to
    // say so. They were two maps keyed on the same string, and #1084's re-key
    // had to touch both — a half-done one would have left the delegation
    // pointing at a key no site produces, so `acceptInvitation` would fall
    // through to "your own function must run the guard", which it does not and
    // must not. The failure would have read as a missing guard on the
    // invitation path rather than as a stale key.
    const orphaned = Object.keys(GUARD_DELEGATED_TO).filter(
      (site) => !ASSIGNS_A_ROLE.includes(site),
    );
    expect(
      orphaned,
      "A delegation keyed on something ASSIGNS_A_ROLE does not contain. Both lists key on " +
        `\`file::function::model.op#NofM\` and both have to move together:\n\n  ${orphaned.join("\n  ")}\n`,
    ).toEqual([]);
  });

  it("every delegation names a function that exists in the same file", () => {
    for (const [site, delegate] of Object.entries(GUARD_DELEGATED_TO)) {
      const file = site.split("::")[0]!;
      const names = functionBlocks(readFileSync(file, "utf8")).map((b) => b.name);
      expect
        .soft(names, `${site} delegates to a ${delegate} that is not there`)
        .toContain(delegate);
    }
  });
});
