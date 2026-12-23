import irTehranNeighbourhoods from "./data/ir-tehran-neighbourhoods.json" with { type: "json" };
import ir from "./data/ir.json" with { type: "json" };
import { checkPacks, type DivisionPack } from "./format.js";

/**
 * The division packs this image carries. Imported, not read from a directory at
 * run time, so the build carries them and a missing file is a build error
 * rather than an empty list in production.
 *
 * A new pack is a file under `data/`, written by its generator under
 * `scripts/geo/packs/`, and one line here.
 */
const SHIPPED: readonly unknown[] = [ir, irTehranNeighbourhoods];

let packs: ReadonlyMap<string, DivisionPack> | undefined;

/** Every shipped pack, checked once, in dependency order. A broken pack fails the first read. */
export function divisionPacks(): ReadonlyMap<string, DivisionPack> {
  packs ??= new Map(checkPacks(SHIPPED).map((pack) => [pack.key, pack]));
  return packs;
}

export function findDivisionPack(key: string): DivisionPack | undefined {
  return divisionPacks().get(key);
}

/** The packs that list `key` in their `requires`. */
export function packsRequiring(key: string): DivisionPack[] {
  return [...divisionPacks().values()].filter((pack) => pack.requires.includes(key));
}
