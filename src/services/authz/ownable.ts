/**
 * The models that carry record-level access rules (M33 T33.3c).
 *
 * One declaration, read by the code that enforces the rules and by the
 * meta-test that checks nobody forgot to. Adding a model here is what makes the
 * meta-test start demanding a scoped reader for it — which is the point: the
 * list is the thing you change when a model becomes ownable, and the failure
 * that follows tells you what is still missing.
 */

export interface OwnableModel {
  /** The Prisma model's delegate name, as it appears in `prisma.<name>.findMany`. */
  readonly delegate: string;
  /** The physical table, for the raw-SQL read paths. */
  readonly table: string;
  /** The Prisma field naming the owner, for `scopedQuery`. */
  readonly ownerField: string;
  /** The same column in SQL. */
  readonly ownerColumn: string;
  /** Whether rows also carry per-record visibility (T33.3b). */
  readonly hasVisibility: boolean;
  /**
   * The files whose read paths must apply the rules. The meta-test reads these,
   * so a new repository over an ownable model has to be declared here before it
   * can be trusted.
   */
  readonly readPaths: readonly string[];
}

export const OWNABLE_MODELS: readonly OwnableModel[] = [
  {
    delegate: "entry",
    table: "entries",
    // The column already existed as the authorship field; T33.3a adopted it
    // rather than adding a second column meaning the same thing.
    ownerField: "authorId",
    ownerColumn: "author_id",
    hasVisibility: true,
    readPaths: [
      "src/repositories/content/entry.repository.ts",
      "src/repositories/content/search.repository.ts",
      "src/services/admin-search/entries.search.ts",
    ],
  },
];

/** Lookup by delegate name, for a caller that has a model and wants its rules. */
export function ownableModel(delegate: string): OwnableModel | undefined {
  return OWNABLE_MODELS.find((m) => m.delegate === delegate);
}
