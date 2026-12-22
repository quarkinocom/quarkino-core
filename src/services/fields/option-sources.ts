import { composedMap } from "../../modules/composed.js";

/**
 * Where a choice field's options come from when they are not written into
 * its definition (#1303).
 *
 * A `select` stores its options as data, which is right for a list an operator
 * writes (the colours a shop sells) and wrong for one the composition decides:
 * the kinds of thing a shop may sell are whatever the enabled modules
 * contribute, and a list copied into a field's definition is out of date the
 * day a module is switched on. Such a field names a **source**
 * (`config.optionsFrom`), and its options are read from it each time: by the
 * validation of a write and by the metadata a panel renders, which therefore
 * cannot disagree.
 *
 * A source is contributed through `contributes.fieldOptionSources` by the unit
 * that owns the list. While that unit is off the source is not composed: the
 * field offers nothing, a stored value stays as it is, and writing one is
 * refused, the rule a module's field type follows (M72 T72.3).
 */
export interface FieldOption {
  readonly value: string;
  readonly label: string;
}

export interface FieldOptionSource {
  /** `<unit>.<subject>.<noun>`, as a strategy slot's: what `config.optionsFrom` names. */
  readonly id: string;
  /** The version it was opened in. */
  readonly since: string;
  readonly description: string;
  /**
   * The catalogue key of the name a panel shows for the list (#146), in the
   * owning unit's namespace. Optional so a source written before the
   * listing keeps working: it is then listed with its description alone.
   */
  readonly labelKey?: string;
  /** The options now. Pure, and cheap: read on every write of a field that names it. */
  options(): readonly FieldOption[];
}

const ID = /^[a-z][a-z0-9_]*(?:\.[a-z][A-Za-z0-9]*){2,}$/;
const SINCE = /^\d+\.\d+\.\d+$/;

export function assertFieldOptionSource(source: FieldOptionSource): void {
  const name = `Field option source "${String(source?.id)}"`;
  if (typeof source?.id !== "string" || !ID.test(source.id)) {
    throw new Error(`${name}: its id must be <unit>.<subject>.<noun>, as commerce.order.lineKind.`);
  }
  if (typeof source.since !== "string" || !SINCE.test(source.since)) {
    throw new Error(`${name}: \`since\` must be the version it was opened in, as 1.0.0.`);
  }
  if (typeof source.description !== "string" || source.description.trim() === "") {
    throw new Error(`${name} has no description.`);
  }
  if (source.labelKey !== undefined && (typeof source.labelKey !== "string" || !source.labelKey)) {
    throw new Error(`${name}: \`labelKey\` must be a catalogue key.`);
  }
  if (typeof source.options !== "function") {
    throw new Error(`${name} has no \`options\`.`);
  }
}

export function defineFieldOptionSource(source: FieldOptionSource): FieldOptionSource {
  assertFieldOptionSource(source);
  return Object.freeze({ ...source });
}

/** The unit a source's id names as its owner. */
export const optionSourceUnit = (id: string): string => id.slice(0, id.indexOf("."));

function buildRegistry(
  sources: readonly FieldOptionSource[],
): ReadonlyMap<string, FieldOptionSource> {
  const map = new Map<string, FieldOptionSource>();
  for (const source of sources) {
    assertFieldOptionSource(source);
    if (map.has(source.id)) throw new Error(`Duplicate field option source: "${source.id}"`);
    map.set(source.id, source);
  }
  return map;
}

const REGISTRY = composedMap("fieldOptionSources", buildRegistry);

/** A source as the admin API lists it: what `optionsFrom` may name (#146). */
export interface FieldOptionSourceListing {
  key: string;
  labelKey: string | null;
  description: string;
  since: string;
}

/** Every source composed here, in the registry's order: the values `optionsFrom` accepts now. */
export function listFieldOptionSources(): FieldOptionSourceListing[] {
  return REGISTRY.values().map((source) => ({
    key: source.id,
    labelKey: source.labelKey ?? null,
    description: source.description,
    since: source.since,
  }));
}

/** The source composed here under `id`, or undefined while its unit is off. */
export function getFieldOptionSource(id: string): FieldOptionSource | undefined {
  return REGISTRY.get(id);
}

/** Whether any unit the composition knows defines it, running here or not. */
export function isDefinedOptionSource(id: string): boolean {
  return REGISTRY.defined(id) !== undefined;
}

/** The source a choice field's config names, or undefined where its options are its own. */
export function optionSourceOf(config: unknown): string | undefined {
  if (!config || typeof config !== "object") return undefined;
  const named = (config as { optionsFrom?: unknown }).optionsFrom;
  return typeof named === "string" && named !== "" ? named : undefined;
}

/**
 * The options of a field whose config names a source: the source's, or none
 * while it is not composed. Undefined where the config names no source, and
 * the field's own `options` stand.
 */
export function sourcedOptions(config: unknown): readonly FieldOption[] | undefined {
  const id = optionSourceOf(config);
  if (id === undefined) return undefined;
  return getFieldOptionSource(id)?.options() ?? [];
}
