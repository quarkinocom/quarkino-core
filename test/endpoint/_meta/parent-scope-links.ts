/**
 * How a row declared `scoped("<Parent>")` actually reaches its parent — read
 * out of the Prisma schema, never guessed from the model's name (#688).
 *
 * ## Why the schema and not a convention
 *
 * The obvious rule is "`Attachment: scoped("Asset")` narrows through `asset` /
 * `assetId`", and it is right about most of the 53. It is wrong about enough of
 * them to matter, and each exception is invisible until something asks:
 *
 *   - `EntryBlock: scoped("Entry")` reaches it through **`parentEntry`** /
 *     `parentEntryId`, not `entry`;
 *   - `ExportScheduleRun: scoped("ExportSchedule")` through **`schedule`** /
 *     `scheduleId`;
 *   - `CaseDownloadToken: scoped("CaseDocument")` through **`document`** /
 *     `documentId`.
 *
 * A convention would have accepted a read narrowing on the wrong field, or —
 * worse — flagged a correct one, and both failures look like the rule working.
 *
 * ## And it found a declaration that cannot be true
 *
 * Deriving rather than assuming is also what surfaced `PaymentTransaction:
 * scoped("Order")`: the model is polymorphic (`relatedType` / `relatedId`, of
 * which `"order"` is one value and a wallet deposit another) and has no
 * relation to `Order` at all. A convention would have looked for `order` /
 * `orderId`, found neither, and reported it as an unnarrowed read — the right
 * colour of answer for entirely the wrong reason.
 */

import { SCHEMA_DIR, readSchemaSources } from "../../../src/data/models/schema-source.js";

export interface ParentLink {
  /** Relation field(s) on the child pointing at the parent model. */
  relations: string[];
  /** The foreign-key scalar(s) those relations are held by. */
  foreignKeys: string[];
}

/** Every `model X { … }` body in the schema, keyed by model name. */
export function schemaModels(schemaPath = SCHEMA_DIR): Map<string, string> {
  const source = readSchemaSources(schemaPath);
  const out = new Map<string, string>();
  for (const match of source.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    out.set(match[1]!, match[2]!);
  }
  return out;
}

/**
 * The relation field and foreign key by which `child` reaches `parent`.
 *
 * Returns `null` when the schema declares no link at all — which is a FINDING
 * about `scoped-tables.ts`, not a reason to skip the model. The caller decides
 * what to do with it and the rule fails rather than falling silent, because a
 * model excluded from a corpus is exactly what #688 is about.
 */
export function parentLink(
  child: string,
  parent: string,
  models: Map<string, string>,
): ParentLink | null {
  const body = models.get(child);
  if (body === undefined) return null;

  const relations: string[] = [];
  const foreignKeys: string[] = [];
  for (const line of body.split("\n")) {
    // `  order   Order  @relation(fields: [orderId], references: [id])`
    const field = line.match(/^\s*(\w+)\s+(\w+)(\?|\[])?\s/);
    if (!field || field[2] !== parent) continue;
    relations.push(field[1]!);
    const fields = line.match(/fields:\s*\[([^\]]+)]/);
    if (fields) foreignKeys.push(...fields[1]!.split(",").map((f) => f.trim()));
  }
  if (relations.length === 0) return null;
  return { relations: [...new Set(relations)], foreignKeys: [...new Set(foreignKeys)] };
}

/** The balanced `{ … }` starting at `open`, or null if it never closes. */
function balanced(code: string, open: number): string | null {
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === "{") depth += 1;
    else if (code[i] === "}") {
      depth -= 1;
      if (depth === 0) return code.slice(open, i + 1);
    }
  }
  return null;
}

/**
 * Only the regions that can bound a query: a `where: { … }`, and any
 * `const …Where… = { … }` a caller builds and passes in.
 *
 * ## A whitelist, and it took two goes to learn why
 *
 * The first version of this rule matched relation names anywhere in the block
 * and called `listHoldsForAdmin` **narrowed** — an admin read of every
 * organisation's reservations, whose `select` happens to name `cart:`,
 * `cartId:`, `order:` and `orderId:` while projecting columns onto a response.
 *
 * Cutting `select` / `include` / `data` out was the obvious repair and it was
 * still wrong: the same block's DTO mapper writes `productEntryId:
 * row.productEntryId`, so the token survived in a third position nobody had
 * enumerated. **Subtracting the places a token may innocently appear is a list
 * that is never finished**; naming the one place it MUST appear to mean
 * anything is.
 *
 * Both wrong versions produced the answer a guard must never produce: a green
 * over a live unnarrowed admin read, indistinguishable from the green you want.
 *
 * The `const` half is not a convenience. `listClaimQueue`, `listUsers` and
 * `listHoldsForAdmin` all build a `where` in a local and pass it by name, so a
 * `where:`-only whitelist would flag every correctly-narrowed list in the
 * repository — trading a false green for a false red, which is cheaper but
 * still not the truth.
 */
export function whereRegions(code: string): string {
  const regions: string[] = [];
  for (const match of code.matchAll(/\bwhere\s*:\s*\{/g)) {
    const region = balanced(code, match.index + match[0].length - 1);
    if (region) regions.push(region);
  }
  for (const match of code.matchAll(/\bconst\s+\w*[Ww]here\w*\s*(?::[^=\n]*)?=\s*\{/g)) {
    const region = balanced(code, match.index + match[0].length - 1);
    if (region) regions.push(region);
  }
  return regions.join("\n");
}

/**
 * Every relation on `child` that lands on a model carrying its **own**
 * organisation column.
 *
 * ## Why the declared parent is not the only honest route
 *
 * `Reservation` is declared `scoped("Cart")`, and **not one** of its six reads
 * addresses it by `cartId`. They address it by `orderId`, `productEntryId` or
 * `productUnitId` — `Order`, `Entry` and `ProductUnit`, each of which carries
 * its own organisation column. Those reads are bounded to one organisation just
 * as tightly as a `cartId` would bound them; insisting on the declared parent
 * would have produced six exemptions reading *"narrowed through Order instead
 * of Cart"*, which is noise that buries the reads that narrow through nothing.
 *
 * ## And why only an OWN-COLUMN model counts
 *
 * A relation to another *parent*-scoped model proves nothing on its own,
 * because that model's own organisation is exactly what is in question. Two
 * measured examples of what a looser version would have accepted:
 *
 *   - `LegalDocument.creditedSoFar` narrowing by `reversesDocumentId` — a
 *     `LegalDocument` bounded by **another `LegalDocument`**, which is circular;
 *   - `EntryBlock.countBlocksInColumns` narrowing by `columnId` — an
 *     `EntryColumn`, itself parent-scoped through `EntryRow` through `Entry`,
 *     so the chain is unverified at every link.
 *
 * Both would have read as narrowed and neither establishes an organisation. So
 * the chain must terminate in **one** hop at a row whose organisation is known
 * directly, and that is what the sibling rule already guards.
 */
export function ownColumnRelations(
  child: string,
  models: Map<string, string>,
  ownColumn: ReadonlySet<string>,
): { relation: string; foreignKeys: string[]; target: string }[] {
  const body = models.get(child);
  if (body === undefined) return [];
  const out: { relation: string; foreignKeys: string[]; target: string }[] = [];
  for (const line of body.split("\n")) {
    const field = line.match(/^\s*(\w+)\s+(\w+)(\?|\[])?\s/);
    // A list side (`lines OrderLine[]`) is the parent looking down at its
    // children; it is not a key that bounds THIS row to anything.
    if (!field || field[3] === "[]" || !ownColumn.has(field[2]!)) continue;
    const fields = line.match(/fields:\s*\[([^\]]+)]/);
    out.push({
      relation: field[1]!,
      foreignKeys: fields ? fields[1]!.split(",").map((f) => f.trim()) : [],
      target: field[2]!,
    });
  }
  return out;
}

/**
 * A **parent-scope helper**: a function whose whole job is to build
 * `{ <relation>: whereForOrg(...) }` for one parent-scoped model.
 *
 * `attemptOrgWhere` (`refund-resolution.service.ts:130`) is the shape, and
 * discovering these by scanning rather than listing them is the difference
 * between a rule that stays true and a list somebody maintains. Without this
 * form the rule flags M68's `listAttemptsNeedingDecision`, which is correct
 * code — narrowing through a helper is the pattern #692 AC 4 asks the claim
 * queue to adopt, so a guard that could not see it would forbid its own remedy.
 *
 * Returns helper name → the relation key it narrows.
 */
export function parentScopeHelpers(sources: Iterable<[string, string]>): Map<string, string> {
  const out = new Map<string, string>();
  // `function attemptOrgWhere(…): Prisma.XWhereInput { return { order: whereForOrg(…) }; }`
  const DECLARATION =
    /(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\([\s\S]{0,400}?\{\s*return\s*\{\s*(\w+)\s*:\s*(?:whereForOrg|sqlForOrg)\s*\(/g;
  // `const attemptOrgWhere = (…) => ({ order: whereForOrg(…) })`
  const ARROW =
    /(?:export\s+)?const\s+(\w+)\s*=\s*\([\s\S]{0,400}?=>\s*\(?\s*\{\s*(\w+)\s*:\s*(?:whereForOrg|sqlForOrg)\s*\(/g;
  for (const [, source] of sources) {
    for (const pattern of [DECLARATION, ARROW]) {
      pattern.lastIndex = 0;
      for (const match of source.matchAll(pattern)) out.set(match[1]!, match[2]!);
    }
  }
  return out;
}
