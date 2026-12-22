/**
 * The version of a record two people may have open at once (#95).
 *
 * It is the row's `updated_at` under another name, as a page's layout, a
 * collection and a type's sale rules already hand it out: no second column, and
 * a claim that is one conditional statement, so of two saves that read the same
 * version the row lock lets one through and the other finds nothing to claim.
 */
export class StaleRecordError extends Error {
  constructor() {
    super("The record changed after the version this write was based on.");
    this.name = "StaleRecordError";
  }
}

/** Hold a claim (`updateMany` on the id AND the version read) to having found its row. */
export async function claimed(claim: PromiseLike<{ count: number }>): Promise<void> {
  if ((await claim).count !== 1) throw new StaleRecordError();
}
