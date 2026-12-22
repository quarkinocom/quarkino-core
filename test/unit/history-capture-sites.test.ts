import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { trackedModels } from "../../src/services/history/registry.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A writer that changes a TRACKED column records what it changed (#745).
 *
 * `renewal.service.ts` set `Subscription.graceEndsAt = null` on renewal.
 * `registry.ts` already declared `graceEndsAt: "values"` — so the field was
 * tracked, the history table existed, and the only record that a member had
 * ever been in a grace period was destroyed with nothing written in its place.
 * Nothing in the suite could catch it, because nothing was looking at the
 * relationship between the two files.
 *
 * ## Why this is COLUMN-accurate, and why a file-level version was not shipped
 *
 * The obvious probe — "a file that writes a tracked model and never imports
 * `captureChange`" — was written first, during #745, and reported fifteen
 * files. That list was not a defect list and could not be turned into one: a
 * file that writes `Order.internalNote` owes no capture, because that column is
 * not in `Order`'s `fields` map, and a scanner that cannot see WHICH columns a
 * write assigns cannot tell it from a file writing `Order.totalCents`. Fifteen
 * unranked names with a majority of false positives is worse than nothing —
 * it is a list somebody has to re-derive by hand before believing any of it.
 *
 * So the scanner reads the `data` object, takes its top-level keys, and
 * intersects them with the registry's tracked fields for that model. A write
 * that touches no tracked column is not a finding and is never reported.
 *
 * ## Updates and upserts, not creates
 *
 * A create has nothing to destroy. The defect this guards is an overwrite that
 * leaves no record of the previous value, which is what an operator asks about
 * — "what did this used to be" — and what #745 made unanswerable. Including
 * creates would flag every seed and every import for failing to record a
 * before-state that never existed.
 *
 * ## What the scanner CANNOT see, stated so nobody trusts it further
 *
 * - **A raw SQL write.** `$executeRaw` bypasses this entirely, as it bypasses
 *   every other model-level rule in this repository.
 * - **A column assigned indirectly** — `data: patch` where `patch` is built
 *   elsewhere, or a spread of a variable. The keys are not in the call, so the
 *   intersection is empty and the site is silently not a finding. This is the
 *   real hole and it is why {@link CAPTURES_ELSEWHERE} exists rather than being
 *   an absence: a site that legitimately captures one layer up is registered
 *   with the reason, so the register also documents where the scanner is blind.
 * - **Whether the capture is CORRECT.** It asserts a call exists in the same
 *   function, not that it passes the right before-state. A capture that reads
 *   the row after the update records nothing changing, and looks identical
 *   here. #745's own fix reads `beforeRenewal` first for exactly that reason.
 *
 * ## Two maps, because an omission and a decision must not share a list
 *
 * The shape `organization-create-sites.test.ts` uses, for the reason it gives:
 * once a debt register and a decision register share a list, nobody can tell
 * which entries somebody thought about. {@link CAPTURES_ELSEWHERE} is for
 * answers and {@link KNOWN_UNCAPTURED} is for debt whose entries name an issue,
 * and a stale entry in either FAILS, so both empty themselves as the work lands.
 */

/** `Order` → `order`, `RoleAssignment` → `roleAssignment` — Prisma's accessor. */
const accessorOf = (model: string) => model.charAt(0).toLowerCase() + model.slice(1);

/** `order` → the tracked columns of `Order`. Derived, so a seventh model needs no edit here. */
const TRACKED_BY_ACCESSOR = new Map(
  Object.values(trackedModels()).map((definition) => [
    accessorOf(definition.model),
    { model: definition.model, fields: new Set(Object.keys(definition.fields)) },
  ]),
);

/** The clients a write can go through. `tx` is a transaction, `client` an injected one. */
const CLIENT = String.raw`(?:prisma|tx|client|db)`;
/** Only the operations that OVERWRITE. See the file comment on creates. */
const WRITE_OPS = ["update", "updateMany", "upsert"] as const;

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
 * The text between `open` and its matching bracket, skipping strings, template
 * literals and comments.
 *
 * Written out rather than reached for with a regex because the thing being
 * matched is nested by nature: a `data` object holds objects, a call holds
 * calls, and a template literal holds braces that are not braces. A regex that
 * stops at the first `}` reads a two-line write correctly and a real one wrong.
 */
function balanced(source: string, open: number): { text: string; end: number } {
  const pairs: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
  const stack: string[] = [];
  let index = open;
  for (; index < source.length; index += 1) {
    const char = source[index]!;
    const next = source[index + 1];
    if (char === "/" && next === "/") {
      index = source.indexOf("\n", index);
      if (index === -1) break;
      continue;
    }
    if (char === "/" && next === "*") {
      index = source.indexOf("*/", index + 2) + 1;
      if (index === 0) break;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      index += 1;
      for (; index < source.length; index += 1) {
        if (source[index] === "\\") {
          index += 1;
          continue;
        }
        if (source[index] === char) break;
      }
      continue;
    }
    if (pairs[char]) {
      stack.push(pairs[char]);
      continue;
    }
    if (stack.length > 0 && char === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return { text: source.slice(open + 1, index), end: index };
    }
  }
  return { text: source.slice(open + 1), end: source.length };
}

/** The TOP-LEVEL keys of an object literal's body — its assigned columns. */
function topLevelKeys(body: string): string[] {
  const keys: string[] = [];
  let index = 0;
  while (index < body.length) {
    const rest = body.slice(index);
    // `graceEndsAt: value` AND the shorthand `graceEndsAt`. The shorthand is not
    // a stylistic variant to be tolerated — `enterGrace` writes
    // `data: { graceEndsAt }`, so a scanner that only reads `name:` misses the
    // exact column #745 is about, in the file next to the one it is about.
    const match =
      /^\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*([A-Za-z_$][\w$]*)\s*(:|,|$|(?=\}))/.exec(rest);
    if (match) {
      keys.push(match[1]!);
      index += match[0].length;
      // A shorthand has no value to step over — the match already consumed its
      // separator.
      if (match[2] !== ":") continue;
      // Step over this value entirely, so a nested object's keys are not read
      // as columns: `shipTo: { city: x }` assigns `shipTo`, not `city`.
      const valueStart = /[({[]/.exec(body.slice(index));
      const comma = body.indexOf(",", index);
      if (valueStart && (comma === -1 || index + valueStart.index < comma)) {
        index = balanced(body, index + valueStart.index).end + 1;
      } else {
        index = comma === -1 ? body.length : comma + 1;
      }
      continue;
    }
    const comma = body.indexOf(",", index);
    if (comma === -1) break;
    index = comma + 1;
  }
  return keys;
}

/**
 * Every TOP-LEVEL braced block, as `[open, close]` — one per module-level
 * declaration.
 *
 * The scope a capture has to be found in. The first version of this looked
 * backwards for a function HEADER with a regex, and it was wrong in the way
 * that matters: it picked an inner arrow — `$transaction(async (tx) => {` — and
 * reported `entry-pin.service.ts` and `subscription.service.ts` as capturing
 * nothing when both capture four lines below the write. A register built on
 * that would have been a list of false accusations, which is worse than the
 * coarse probe it replaces, because each entry LOOKS specific.
 *
 * Depth is the honest answer: a write and its capture belong to the same
 * top-level declaration, whatever nest of transactions and callbacks sits
 * between them. It is deliberately more permissive than "the same function" —
 * a capture in a nested helper counts — and that is the safe direction for a
 * guard whose false positives cost somebody an afternoon.
 */
function topLevelBlocks(source: string): { open: number; close: number }[] {
  const blocks: { open: number; close: number }[] = [];
  let depth = 0;
  let open = -1;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    const next = source[index + 1];
    if (char === "/" && next === "/") {
      const eol = source.indexOf("\n", index);
      if (eol === -1) break;
      index = eol;
      continue;
    }
    if (char === "/" && next === "*") {
      const close = source.indexOf("*/", index + 2);
      if (close === -1) break;
      index = close + 1;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      index += 1;
      for (; index < source.length; index += 1) {
        if (source[index] === "\\") {
          index += 1;
          continue;
        }
        if (source[index] === char) break;
      }
      continue;
    }
    if (char === "{") {
      if (depth === 0) open = index;
      depth += 1;
      continue;
    }
    if (char === "}") {
      depth -= 1;
      if (depth === 0 && open !== -1) {
        blocks.push({ open, close: index });
        open = -1;
      }
    }
  }
  return blocks;
}

/** The top-level declaration containing this write; the whole file if none does. */
function enclosingBody(blocks: { open: number; close: number }[], source: string, at: number) {
  const block = blocks.find((candidate) => candidate.open < at && candidate.close > at);
  return block ? source.slice(block.open, block.close) : source;
}

export interface WriteSite {
  site: string;
  model: string;
  columns: string[];
  captured: boolean;
}

/** Every write that assigns a tracked column, with the columns it assigns. */
export function trackedWrites(source: string, file = "<inline>"): WriteSite[] {
  const out: WriteSite[] = [];
  const call = new RegExp(String.raw`${CLIENT}\.(\w+)\.(${WRITE_OPS.join("|")})\s*\(`, "g");
  const blocks = topLevelBlocks(source);
  for (const match of source.matchAll(call)) {
    const tracked = TRACKED_BY_ACCESSOR.get(match[1]!);
    if (!tracked) continue;
    const paren = match.index + match[0].length - 1;
    const args = balanced(source, paren).text;

    // `update` and `updateMany` assign under `data`; an `upsert` assigns under
    // `update` for the row that already exists — the create half has nothing to
    // destroy, so it is deliberately not read.
    const key = match[2] === "upsert" ? "update" : "data";
    const assign = new RegExp(String.raw`(?:^|[,{\s])${key}\s*:\s*\{`).exec(args);
    if (!assign) continue;
    const objectAt = args.indexOf("{", assign.index + assign[0].length - 1);
    const columns = topLevelKeys(balanced(args, objectAt).text).filter((column) =>
      tracked.fields.has(column),
    );
    if (columns.length === 0) continue;

    const body = enclosingBody(blocks, source, match.index);
    out.push({
      site: `${file} → ${tracked.model}`,
      model: tracked.model,
      columns: [...new Set(columns)].sort(),
      captured: /captureChanges?\s*\(/.test(body),
    });
  }
  return out;
}

function trackedWritesInRepo(): WriteSite[] {
  return sourceFiles().flatMap((file) => trackedWrites(readFileSync(file, "utf8"), file));
}

/**
 * Writes that touch a tracked column and record nothing ON PURPOSE, each
 * saying why.
 *
 * A reason here must be one somebody can disagree with. "The repository does
 * it" is not; "the capture is in `updateOrder`, which every caller goes
 * through, and this is that function's own body" is.
 */
const CAPTURES_ELSEWHERE: Readonly<Record<string, string>> = {
  "src/services/membership/subscription.service.ts \u2192 Subscription":
    "`enterGrace` and `expireSubscription` capture through `recordSweepTransition`, a sibling " +
    "top-level helper this scanner does not follow into. It deliberately does NOT read the " +
    "before-state: reading first is what reintroduces the race the conditional update exists to " +
    "close, so it synthesises the pair from the one field the sweep moved and says so in its own " +
    "comment. A capture that read the row would be more obviously correct here and less correct.",
  "src/services/order/order-desk.service.ts \u2192 Order":
    "every write in this file is on a DRAFT, and `loadDraft` refuses anything whose `stateKey` is " +
    "not the draft state — so there is no finalised order here to dispute. A draft is RECOMPUTED " +
    "on every keystroke (each line, address, coupon and shipping choice re-runs the whole money " +
    "pipeline), so capturing would file a history row per keystroke and bury the edits that do " +
    "matter. Those happen after finalisation, in `order-edit.service.ts`, which captures. This " +
    "was in #756's debt register when it was filed and is a correction: the triage read the " +
    "columns and not the state gate.",
  "src/services/account/merge/kernel-steps.ts \u2192 Address":
    "the merge of two accounts repoints an address's reference to a phone number from the " +
    "absorbed account's row to the survivor's row of the SAME number. The address's own content is " +
    "not edited, and the merge as a whole is the recorded act: its audit entry names both accounts " +
    "and the step's notes count what moved (F-280 left the merge step out of the history on purpose).",
  "src/repositories/order/order-workflow.repository.ts \u2192 Setting":
    "`writeWorkflowVersion` bumps a machine-maintained revision counter that happens to live in a " +
    "`Setting` row so the settings screen can see it. It is not an operator changing a setting, " +
    "and a history row per workflow edit would record a number nobody disputes beside the edit " +
    "that is already recorded.",
};

/**
 * Writes that should capture and do not — the debt register.
 *
 * Every entry names the issue that clears it, and the ratchet refuses an entry
 * whose site now captures, so the register empties itself as the work lands
 * rather than being tidied by hand.
 */
const KNOWN_UNCAPTURED: Readonly<Record<string, string>> = {};

describe("a writer of a tracked column records what it changed (#745)", () => {
  it("reads the registry and derives the models", () => {
    expect(TRACKED_BY_ACCESSOR.size, "no tracked models").toBeGreaterThan(5);
    expect(TRACKED_BY_ACCESSOR.get("subscription")?.fields.has("graceEndsAt")).toBe(true);
    expect(TRACKED_BY_ACCESSOR.get("order")?.fields.has("totalCents")).toBe(true);
    // The column that is NOT tracked is the whole reason this is column-accurate.
    expect(TRACKED_BY_ACCESSOR.get("order")?.fields.has("internalNote")).toBe(false);
  });

  it("the scanner works, shown on a corpus with a known answer", () => {
    // The verdicts below are only worth what the scanner is worth, and the
    // negatives matter more than the positives here: a scanner that reported
    // every write would reproduce the fifteen-file list this replaces.
    const tracked = `async function f() { await prisma.order.update({ where: { id }, data: { totalCents: 1 } }); }`;
    const untracked = `async function f() { await prisma.order.update({ where: { id }, data: { internalNote: "x" } }); }`;
    const nested = `async function f() { await prisma.order.update({ where: { id }, data: { shipTo: { totalCents: 9 } } }); }`;
    const captured = `async function f() { await prisma.order.update({ where: { id }, data: { totalCents: 1 } }); await captureChange(tx, "order", x); }`;
    const otherFunction = `async function f() { await prisma.order.update({ where: { id }, data: { totalCents: 1 } }); }\nasync function g() { await captureChange(tx, "order", x); }`;
    const upsertUpdate = `async function f() { await prisma.order.upsert({ where: { id }, create: { x: 1 }, update: { totalCents: 2 } }); }`;
    const untrackedModel = `async function f() { await prisma.cart.update({ where: { id }, data: { totalCents: 1 } }); }`;
    const shorthand = `async function f() { await prisma.subscription.updateMany({ where: { id }, data: { graceEndsAt } }); }`;
    const spread = `async function f() { await prisma.order.update({ where: { id }, data: { ...patch } }); }`;

    expect(trackedWrites(tracked).map((w) => w.columns)).toEqual([["totalCents"]]);
    expect(trackedWrites(untracked), "internalNote is not tracked").toEqual([]);
    // `shipTo` IS tracked and is the assigned column; `totalCents` inside it is
    // a value, not a column. A scanner reading nested keys would report both.
    expect(trackedWrites(nested).map((w) => w.columns)).toEqual([["shipTo"]]);
    expect(trackedWrites(captured)[0]?.captured).toBe(true);
    expect(
      trackedWrites(otherFunction)[0]?.captured,
      "a capture in a DIFFERENT function is not this write's",
    ).toBe(false);
    expect(trackedWrites(upsertUpdate).map((w) => w.columns)).toEqual([["totalCents"]]);
    expect(trackedWrites(untrackedModel), "Cart is not a tracked model").toEqual([]);
    // 🔴 The shorthand. `enterGrace` writes exactly this, and #745 is about
    // exactly this column — a scanner reading only `name:` would miss the
    // defect it was built for, in the file beside the one it was found in.
    expect(trackedWrites(shorthand).map((w) => w.columns)).toEqual([["graceEndsAt"]]);
    // A spread carries no keys, so the site is invisible here. Named in the
    // file comment as the scanner's real hole rather than left to be discovered.
    expect(trackedWrites(spread), "a spread hides its columns").toEqual([]);
  });

  it("🔴 every write of a tracked column captures, or is on the record", () => {
    const offenders = trackedWritesInRepo()
      .filter((write) => !write.captured)
      .filter((write) => !CAPTURES_ELSEWHERE[write.site] && !KNOWN_UNCAPTURED[write.site])
      .map((write) => `${write.site} [${write.columns.join(", ")}]`)
      .sort();

    expect(
      [...new Set(offenders)],
      "these overwrite a column the history registry tracks and record nothing, so the previous " +
        "value is destroyed with no answer to 'what did it used to be' — #745's exact shape. " +
        "Call `captureChange` in the same function, reading the BEFORE state first; or register " +
        "the site in CAPTURES_ELSEWHERE with the reason, or in KNOWN_UNCAPTURED with its issue:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("every exemption names a site that still writes without capturing", () => {
    // The ratchet, on both registers. An entry whose site now captures — or
    // which no longer writes a tracked column at all — is a claim nobody
    // rechecked, and it reads exactly like a considered decision.
    const uncaptured = new Set(
      trackedWritesInRepo()
        .filter((write) => !write.captured)
        .map((write) => write.site),
    );
    for (const [site, reason] of Object.entries(CAPTURES_ELSEWHERE)) {
      expect(uncaptured.has(site), `${site} now captures — delete the exemption`).toBe(true);
      expect(reason.length, `${site} must say WHY it records nothing`).toBeGreaterThan(40);
    }
    for (const [site, issue] of Object.entries(KNOWN_UNCAPTURED)) {
      expect(uncaptured.has(site), `${site} now captures — delete the debt entry`).toBe(true);
      expect(issue, `${site} must name the issue that clears it`).toMatch(/#\d+/);
    }
  });

  it("🔴 the rule can fail — it is not a scan over an empty corpus", () => {
    // Non-vacuity, and the specific thing being ruled out is a scanner that
    // silently stopped matching: a regex change, a client name that is not in
    // CLIENT, or a `data` shape it no longer reads would produce an empty
    // offender list that looks exactly like a clean repository.
    const all = trackedWritesInRepo();
    expect(all.length, "the scanner found no tracked write anywhere in src/").toBeGreaterThan(5);
    expect(
      all.some((write) => write.captured),
      "no write anywhere captures — the capture check matches nothing",
    ).toBe(true);
    // And the corpus is the real one, not a directory that failed to walk.
    expect(sourceFiles().length).toBeGreaterThan(400);
  });
});
