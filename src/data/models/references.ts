/**
 * Which way the schema's foreign keys point, by owner (M73 T73.1, D-004).
 *
 * D-004's reference rules, as data a check can read. A foreign key is
 * classified by the owner of the table that holds it and the owner of the
 * table it points at: the kernel, or a module (`modelOwner`, M72 T72.7). Two
 * directions break a rule:
 *
 * - kernel → module (D73.2 rule 3, D-002 rule 8): the kernel would depend on
 *   a table a module owns and changes on its own schedule, which D-002 rule 7
 *   already forbids for code;
 * - module → module AGAINST the dependency graph (D73.7): a module holding a
 *   key into a module it does not depend on.
 *
 * The references that break a rule today are {@link REFERENCE_EXCEPTIONS},
 * each with its reason and the task that removes it. The list is exact in
 * both directions: a new breach fails naming itself, and an exception whose
 * foreign key is gone fails too, so the list cannot outlive what it excuses.
 *
 * The functions are pure. The caller supplies the owners and the dependency
 * graph, so the same rules read the schema's relation fields (the contract
 * test) and, from T73.3, the migrated database's catalogue (`db:check`
 * invariant 8).
 */

export interface ForeignKey {
  /** The model that holds the key. */
  model: string;
  /** Its relation field, the one declaring `fields: [...]`. */
  field: string;
  /** The model the key points at. */
  target: string;
}

export type ReferenceKind =
  | "within"
  | "module-to-kernel"
  | "kernel-to-module"
  | "along-dependency"
  | "against-dependency"
  | "unowned";

export interface ReferenceException {
  model: string;
  field: string;
  target: string;
  /** The decision that records it. */
  decision: "D73.7" | "D73.8";
  reason: string;
  removedBy: string;
}

/** Keyed `Model.field`: a model can hold two keys into one table. */
export function referenceKey(reference: Pick<ForeignKey, "model" | "field">): string {
  return `${reference.model}.${reference.field}`;
}

export const REFERENCE_EXCEPTIONS: readonly ReferenceException[] = [
  {
    model: "PendingErasure",
    field: "legalDocument",
    target: "LegalDocument",
    decision: "D73.8",
    reason:
      "an erasure request a retention obligation postpones names the fiscal document holding it back",
    removedBy: "M76 T76.2",
  },
  {
    model: "DownloadGrant",
    field: "order",
    target: "Order",
    decision: "D73.7",
    reason: "a grant bought rather than given through a lead form names the order that issued it",
    removedBy: "M76 T76.2",
  },
  {
    model: "DownloadGrant",
    field: "orderLine",
    target: "OrderLine",
    decision: "D73.7",
    reason: "and the order line, which keeps one grant per line, field and item",
    removedBy: "M76 T76.2",
  },
];

/**
 * Every foreign key the schema declares: each relation field that names the
 * holding columns (`@relation(... fields: [...])`). The back-relation on the
 * other side names none and is not a key; Prisma needs both sides of a
 * relation, so the kernel's models carry back-relations to module models that
 * are not references.
 */
export function foreignKeysInSchema(source: string): ForeignKey[] {
  const models = new Set([...source.matchAll(/^model\s+(\w+)\s*\{/gm)].map((match) => match[1]!));
  const keys: ForeignKey[] = [];
  for (const [, model, body] of source.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    for (const line of body!.split("\n")) {
      const field = /^\s+(\w+)\s+(\w+)(?:\[\]|\?)?\s+(.*)$/.exec(line);
      if (!field || !models.has(field[2]!)) continue;
      if (!/@relation\([^)]*\bfields:\s*\[/.test(field[3]!)) continue;
      keys.push({ model: model!, field: field[1]!, target: field[2]! });
    }
  }
  return keys;
}

/** A module, with everything it depends on, however indirectly. */
function dependencyClosure(
  id: string,
  dependsOn: ReadonlyMap<string, readonly string[]>,
): Set<string> {
  const closure = new Set<string>();
  const pending = [...(dependsOn.get(id) ?? [])];
  while (pending.length > 0) {
    const next = pending.pop()!;
    if (closure.has(next)) continue;
    closure.add(next);
    pending.push(...(dependsOn.get(next) ?? []));
  }
  return closure;
}

/**
 * The direction of one key. A module may reference a module it depends on,
 * directly or through another: the one it names must be installed for it to
 * be, so the table it points at exists.
 */
export function classifyReference(
  key: ForeignKey,
  ownerOf: (model: string) => string | undefined,
  dependsOn: ReadonlyMap<string, readonly string[]>,
): ReferenceKind {
  const from = ownerOf(key.model);
  const to = ownerOf(key.target);
  if (from === undefined || to === undefined) return "unowned";
  if (from === to) return "within";
  if (to === "kernel") return "module-to-kernel";
  if (from === "kernel") return "kernel-to-module";
  return dependencyClosure(from, dependsOn).has(to) ? "along-dependency" : "against-dependency";
}

/** The keys that break a reference rule, whether or not an exception excuses them. */
export function ruleBreakingReferences(
  keys: readonly ForeignKey[],
  ownerOf: (model: string) => string | undefined,
  dependsOn: ReadonlyMap<string, readonly string[]>,
): ForeignKey[] {
  return keys.filter((key) => {
    const kind = classifyReference(key, ownerOf, dependsOn);
    return kind === "kernel-to-module" || kind === "against-dependency" || kind === "unowned";
  });
}
