import type { ImportCellError } from "./types.js";

/**
 * A row refused by the service it was handed to, with the service's own reason
 * (#758).
 *
 * `apply` returns what a row DID; it has no way to say "the domain refused
 * this". So a refusal was thrown as whatever the domain threw, and the engine
 * reported every one of them as `transfer.import.row.service_failed` — which
 * is the right answer for an error nobody anticipated and the wrong one for a
 * refusal somebody wrote on purpose. "Row 12 could not be processed" tells an
 * operator nothing; "a cost cannot be declared on a movement that takes stock
 * out" tells them which cell to change.
 *
 * A definition throws this — never the domain error itself — so which errors
 * reach the operator is decided by the definition that knows their meaning.
 * Every key it carries is a message key of our own, never a database message:
 * the engine's rule that a failure does not quote what the database said
 * (`row-savepoint.ts`) holds, because nothing here came from the database.
 *
 * The row is rolled back all the same. Throwing is what does that in every
 * phase: the preview's savepoint, the best-effort row's own transaction and
 * the all-or-nothing run's single one.
 */
export class ImportRowRefusal extends Error {
  constructor(readonly errors: readonly ImportCellError[]) {
    super(errors.map((error) => error.key).join(", "));
    this.name = "ImportRowRefusal";
  }
}
