import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tableScope } from "../../src/services/authz/scoped-tables.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A row that carries its own organisation is written into the one it belongs
 * to (#707).
 *
 * Seven models declared `scoped()` had create paths that assigned the column
 * from a constant — `organizationId: ROOT_ORGANIZATION_ID`, with no comment —
 * so every tenant's orders, carts, cases, posts, forms and submissions pooled
 * in root. The reads were correct and vacuous: they narrowed by a column
 * production could only give one value, so the guard on them passed while
 * measuring nothing.
 *
 * ## Why this is derived rather than listed
 *
 * A list of the known sites would be complete on the day it was written. The
 * models come from `scoped-tables.ts` — the same declaration the read guards
 * use — so a NEW org-scoped model whose create path pins a constant lands here
 * without anybody remembering to add it.
 *
 * ## What this guard does NOT catch, stated so nobody trusts it further
 *
 * Every one of these columns carries `@default("org_root")` in the schema, so
 * a create that simply OMITS the field compiles, runs, and writes root — the
 * same bug spelled as an absence, and invisible to a scanner looking for a
 * constant. The fixes below therefore do two things: they take the organisation
 * from a real source, and they make the field REQUIRED in the repository's own
 * input type, which is what turns the omission into a type error. A create path
 * fixed without that second half is one refactor away from the original defect.
 *
 * ## Two maps, because an omission and a decision must not share a list
 *
 * {@link DELIBERATELY_ROOT} is for answers and {@link KNOWN_PINNED} is for debt,
 * and they are separate for the reason `organization-scope-parent-reads.test.ts`
 * keeps its own two apart: once they share a list, nobody can tell which
 * entries someone thought about. A debt entry must name an issue and the
 * assertion enforces it; an exemption must carry a reason long enough to
 * disagree with, the way `inventory/verification.ts` spends eight lines saying
 * why it pins a READ to root.
 */

/** Models that carry their OWN organisation column (not inherited via a parent). */
const OWN_COLUMN = new Set(
  Object.entries(tableScope())
    .filter(([, scope]) => scope.scope === "organization" && scope.via === null)
    .map(([model]) => model),
);

/** `Order` → `order`, `UgcPost` → `ugcPost` — Prisma's client accessor. */
const accessorOf = (model: string) => model.charAt(0).toLowerCase() + model.slice(1);
const ACCESSORS = new Map([...OWN_COLUMN].map((model) => [accessorOf(model), model]));

function sourceFiles(dir = "src"): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry === "generated") continue;
      out.push(...sourceFiles(path));
    } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
      out.push(path);
    }
  }
  return out;
}

/**
 * `file → Model` for every create that pins the organisation to a constant.
 *
 * Anchored on the ASSIGNMENT and searched backwards for the accessor that owns
 * it, rather than matching a `create(...)` block and looking inside. The first
 * version did the latter, capped the block at 1200 characters, and silently
 * missed `createOrder` — the largest create in the repository and the one the
 * issue leads with. A scanner that misses the site the issue is about is the
 * exact failure this file exists to prevent, one level up.
 */
function pinnedCreates(source: string, file = "<inline>"): { site: string; model: string }[] {
  const out: { site: string; model: string }[] = [];
  for (const match of source.matchAll(/organizationId:\s*([A-Z][A-Z0-9_]*)\b/g)) {
    const before = source.slice(0, match.index);
    const owner = [...before.matchAll(/(?:prisma|tx)\.(\w+)\.(create|createMany|upsert)\(/g)].pop();
    if (!owner) continue;
    const model = ACCESSORS.get(owner[1]!);
    if (!model) continue;
    // Only when the assignment is INSIDE that call. A `});` between the two
    // means the create already closed and this belongs to something else — a
    // brace COUNT does not work here, because the opening brace of whatever
    // follows the call inflates it.
    if (/\}\s*\)\s*;/.test(before.slice(owner.index))) continue;
    out.push({ site: `${file} → ${model}`, model });
  }
  return out;
}

function pinnedCreatesInRepo(): { site: string; model: string }[] {
  return sourceFiles().flatMap((file) => pinnedCreates(readFileSync(file, "utf8"), file));
}

/**
 * Create paths that pin the organisation on purpose, each saying why.
 *
 * A reason here has to be one somebody can disagree with. "It is a guest cart"
 * is not; "a guest cart is created before any organisation is known, and
 * binding it at checkout is the decision" is.
 */
const DELIBERATELY_ROOT: Readonly<Record<string, string>> = {
  "src/services/media/reference-data.ts → Asset":
    "the placeholder images are the install's reference data (M71 T71.3, D-003): the sync writes " +
    "them before any tenant exists, settings and recipes name them, and every organisation that " +
    "wants its own logo uploads one through the library into its own organisation.",
  "src/services/inventory/reference-data.ts → InventoryCostingPolicy":
    "the instance's starting costing policy (D67.1, M71 T71.4): the root organisation's row IS " +
    "the instance's, as the model says, and the one the migration always wrote. A tenant that " +
    "wants another method records its own row through the panel, in its own organisation.",
};

/**
 * Create paths that pin it and should not — the debt register.
 *
 * Every entry names the issue that clears it, and the ratchet below refuses an
 * entry whose site no longer pins, so the register empties itself as the work
 * lands rather than being tidied by hand.
 *
 * The three that are left share ONE unanswered question, and it is not this
 * issue's to answer: which organisation does a request that carries no
 * `x-organization` header belong to? `pickActingOrganization` answers root by
 * compatibility today; a multi-tenant instance would answer from the HOST,
 * which is #712. The four sites already fixed did NOT need that answer —
 * a submission belongs to its form, a post to its entry, an order to its cart
 * or to the operator who rang it up — and separating those two groups was most
 * of the work of #707.
 *
 * - **Cart** was the root of the storefront half, and #1106 answered it: a
 *   cart is bound when it is created, to the organisation the storefront
 *   declared with `x-storefront-key`, or to root when it declared none.
 *   `createOrder` takes the CART's organisation, so that one answer fixed the
 *   storefront order path too.
 * - **Case** is the same question wearing different clothes: a case is opened
 *   by a signed-in customer, its `contentType` is instance-wide (`global_`),
 *   and its `entry` is nullable — so neither parent can supply the answer.
 * `Asset` was here and is not any more (#755). It looked like a third question
 * — is media instance-wide? — and the repository had already answered it, in
 * `UploadPolicy`'s own reason: "assets are scoped, the rules they are accepted
 * under are the instance's". All FIVE of its upload doors had a source in hand
 * (the fifth was found by the required field, not by the count). What made it
 * real work rather than threading is that per-policy dedupe (#739) becomes a
 * cross-tenant leak the moment the column stops being a constant.
 */
const KNOWN_PINNED: Readonly<Record<string, string>> = {
  "src/repositories/case/case.repository.ts \u2192 Case": "#707",
};

describe("an org-scoped row is written where the caller is acting (#707)", () => {
  it("reads the declaration and finds the accessors", () => {
    expect(OWN_COLUMN.size, "no model carries its own organisation column").toBeGreaterThan(10);
    expect(OWN_COLUMN.has("Order")).toBe(true);
    expect(ACCESSORS.get("ugcPost")).toBe("UgcPost");
  });

  it("the scanner works, shown on a corpus with a known answer", () => {
    // Two positives and three negatives, because the verdicts below are only
    // worth what the scanner is worth — and its first version passed this
    // file's own rule while missing `createOrder`.
    const pinned = `await tx.order.create({ data: { organizationId: ROOT_ORGANIZATION_ID, x: 1 } });`;
    const deep = `await prisma.order.create({\n  data: {\n    a: 1,\n${"    b: 2,\n".repeat(400)}    organizationId: ROOT_ORGANIZATION_ID,\n  },\n});`;
    const fromCaller = `await tx.order.create({ data: { organizationId: input.organizationId } });`;
    const notACreate = `await prisma.order.updateMany({ where: { organizationId: ROOT_ORGANIZATION_ID } });`;
    const afterTheCall = `await prisma.order.create({ data: { x: 1 } });\nconst y = { organizationId: ROOT_ORGANIZATION_ID };`;

    expect(pinnedCreates(pinned).map((r) => r.model)).toEqual(["Order"]);
    expect(
      pinnedCreates(deep).map((r) => r.model),
      "a long create is still a create",
    ).toEqual(["Order"]);
    expect(pinnedCreates(fromCaller)).toEqual([]);
    expect(pinnedCreates(notACreate)).toEqual([]);
    expect(pinnedCreates(afterTheCall), "the create had already closed").toEqual([]);
  });

  it("no create pins the organisation to a constant", () => {
    const offenders = pinnedCreatesInRepo()
      .map((row) => row.site)
      .filter((site) => DELIBERATELY_ROOT[site] === undefined && KNOWN_PINNED[site] === undefined)
      .sort();
    expect(
      [...new Set(offenders)],
      "these write an org-scoped row into a fixed organisation, so every tenant's rows pool " +
        "there and the read guards narrow by a column that only ever holds one value. Take the " +
        "organisation from a real source \u2014 the caller, or the parent the row hangs off \u2014 or " +
        "record it in DELIBERATELY_ROOT with a reason, or in KNOWN_PINNED with the issue that " +
        "will clear it.",
    ).toEqual([]);
  });

  it("every entry in either map names a site that still pins", () => {
    const pinned = new Set(pinnedCreatesInRepo().map((row) => row.site));
    const stale = [...Object.keys(DELIBERATELY_ROOT), ...Object.keys(KNOWN_PINNED)].filter(
      (site) => !pinned.has(site),
    );
    expect(stale, "listed here and no longer pinning \u2014 delete the entry").toEqual([]);
  });

  it("an exemption gives a reason; a debt entry gives an issue", () => {
    for (const [site, reason] of Object.entries(DELIBERATELY_ROOT)) {
      expect(reason.length, `${site} needs a reason somebody can disagree with`).toBeGreaterThan(
        80,
      );
    }
    for (const [site, issue] of Object.entries(KNOWN_PINNED)) {
      expect(issue, `${site} is debt and must name the issue that clears it`).toMatch(/^#\d+$/);
    }
  });
});
