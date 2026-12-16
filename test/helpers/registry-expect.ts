import { expect } from "vitest";
import { currentComposition } from "../../src/modules/composed.js";
import { slotSpecOf } from "../../src/modules/composition.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import type { SlotName } from "../../src/modules/contributions.js";
import { FIRST_PARTY_MODULES } from "../../src/modules/index.js";
import type { CompositionUnit } from "../../src/modules/types.js";

/**
 * What a registry holds, stated as members instead of a count (M72 T72.8).
 *
 * `toHaveLength(120)` on a registry fails when any module contributes one more
 * entry, and passes when one entry is swapped for another. A pinned count must
 * record its members: the kernel's, exactly, by key, and every module's, read
 * from its manifest, so a module that adds an entry changes nothing here and a
 * kernel entry that is replaced is named, with the entry that replaced it.
 */
export interface RegistryExpectation {
  /** The slot the registry is composed from. Its `keyOf` names an entry. */
  readonly slot: SlotName;
  /** The kernel's entries, by key, exactly. */
  readonly kernel: readonly string[];
  /**
   * The units whose contributions must all be present. By default, the units of
   * the composition in effect, which is what the registry itself reads; with
   * none (a registry read outside any app), every first-party module, which is
   * what such a registry holds (M72 T72.10).
   */
  readonly modules?: readonly Pick<CompositionUnit, "id" | "contributes">[];
}

/**
 * Each way `entries` and the expectation disagree, one line each; empty when
 * they agree. An entry that is a string is its own key.
 */
export function registryProblems(
  entries: Iterable<unknown>,
  { slot, kernel, modules }: RegistryExpectation,
): string[] {
  // A registry that lists its keys (`listRuleTypes()`) is read as those keys.
  // The kernel's slot or the one a first-party module declares (M76 D76.8).
  const specKey = slotSpecOf(firstPartyComposition(), slot)!.keyOf as (entry: unknown) => string;
  const keyOf = (entry: unknown) => (typeof entry === "string" ? entry : specKey(entry));
  const keys = [...entries].map((entry) => keyOf(entry));
  const problems: string[] = [];

  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) problems.push(`"${key}" is in the registry twice.`);
    seen.add(key);
  }

  const ownerOf = new Map<string, string>();
  const composition = modules ? undefined : currentComposition();
  if (composition) {
    for (const { owner, entry } of composition.slot<unknown>(slot).owned) {
      if (owner !== "kernel") ownerOf.set(keyOf(entry), owner);
    }
  } else {
    for (const unit of modules ?? FIRST_PARTY_MODULES) {
      for (const entry of (unit.contributes[slot] ?? []) as readonly unknown[]) {
        ownerOf.set(keyOf(entry), unit.id);
      }
    }
  }
  const expected = new Set(kernel);
  for (const key of kernel) {
    const owner = ownerOf.get(key);
    if (owner) problems.push(`The kernel's list names "${key}", which "${owner}" contributes.`);
  }

  const kernelSeen = new Set([...seen].filter((key) => !ownerOf.has(key)));
  for (const key of [...kernelSeen].sort()) {
    if (!expected.has(key)) {
      problems.push(
        `"${key}" is in the registry, and neither the kernel's list nor a module contributes it.`,
      );
    }
  }
  for (const key of [...expected].sort()) {
    if (!kernelSeen.has(key) && !ownerOf.has(key)) {
      problems.push(`The kernel's "${key}" is not in the registry.`);
    }
  }
  for (const [key, owner] of [...ownerOf].sort(([a], [b]) => a.localeCompare(b))) {
    if (!seen.has(key))
      problems.push(`"${key}", contributed by "${owner}", is not in the registry.`);
  }
  return problems;
}

/** `registryProblems` as an assertion: every disagreement at once. */
export function expectRegistry(entries: Iterable<unknown>, expectation: RegistryExpectation): void {
  const problems = registryProblems(entries, expectation);
  expect(problems, `${expectation.slot}:\n  ${problems.join("\n  ")}`).toEqual([]);
}
