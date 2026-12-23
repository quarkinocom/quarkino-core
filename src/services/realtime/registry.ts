import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import { composedDerived } from "../../modules/composed.js";
import type { AnyStreamKind } from "./define.js";

/**
 * The stream kinds composed here (M81 T81.2), each with its events' schemas
 * compiled once: an event is validated on every publish, and text arriving in
 * pieces is the hot path.
 */
export interface DeclaredKind {
  readonly kind: AnyStreamKind;
  readonly validators: ReadonlyMap<string, ValidateFunction>;
}

function compile(kinds: readonly AnyStreamKind[]): ReadonlyMap<string, DeclaredKind> {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  return new Map(
    kinds.map((kind) => [
      kind.key,
      {
        kind,
        validators: new Map(
          Object.entries(kind.events).map(([name, schema]) => [name, ajv.compile(schema)]),
        ),
      },
    ]),
  );
}

const KINDS = composedDerived<AnyStreamKind, ReadonlyMap<string, DeclaredKind>>(
  "streamKinds",
  compile,
);

/** The kind composed here under `key`, or undefined while its unit is off or nobody declared it. */
export function declaredKind(key: string): DeclaredKind | undefined {
  return KINDS().get(key);
}

/** Every kind composed here. */
export function declaredKinds(): readonly DeclaredKind[] {
  return [...KINDS().values()];
}
