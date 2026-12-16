import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * A project's entries in the core's listing guards (#1380).
 *
 * Some guards hold a list of decisions inside the test: the files that write a
 * history-tracked model and capture it, the ones that do not and say why, the
 * strings a test puts where a capability goes that are not grants. In a fork
 * those lists are in core files the project may not edit, so the project's
 * decisions live in a file of its own, which the core never ships:
 *
 *   test/projects/guard-entries.ts
 *
 * Each guard reads its own list and the project's together, by the same rules,
 * and holds every project entry to the project's folders: a project decides
 * about its own files, never about the core's. Every entry fails closed — a
 * file that is not there, or a list misspelled, leaves the project's writes and
 * grants unaccounted for, and the guard names them.
 */
/** What a write that loses at a unique key's index answers (`key-collision-answers`, #954). */
export type CollisionAnswer = "409" | "upsert" | "race-resolved" | "no-writer";

export interface CollisionRow {
  /** What a caller gets when the write loses at this index. */
  readonly answers: CollisionAnswer;
  /** The file that decides it — checked to exist, and to be able to raise a 409. */
  readonly decidedIn?: string;
  /** Required whenever the answer is not 409: why this collision is not a refusal. */
  readonly why?: string;
}

/**
 * How an authored URL is protected (`authored-url-fields`, #1461).
 *
 * - `navigable` — goes through `navigableTarget`/`validateRedirectTarget`, the
 *   shared validator. The only verdict that means "the corpus covers it".
 * - `sanitised` — passes through an HTML sanitiser with a scheme allow-list.
 * - `not-authored` — the value is not client-supplied on any path.
 * - `no-navigation` — it is client-supplied and nothing ever renders it as a
 *   location.
 */
export type UrlTrust = "navigable" | "sanitised" | "not-authored" | "no-navigation";

export interface AuthoredUrlRow {
  readonly trust: UrlTrust;
  /** What validates it, or why nothing needs to: a sentence somebody can disagree with. */
  readonly reason: string;
}

export interface ProjectGuardEntries {
  /** `history-writes`: files that write a tracked model and record the change. */
  readonly historyCapturing?: Readonly<Record<string, string>>;
  /** `history-writes`: files that write a tracked model without a record, and why. */
  readonly historyExempt?: Readonly<Record<string, string>>;
  /** `granted-capabilities`: `<file>|<value>` → why the string is not a grant. */
  readonly notAGrant?: Readonly<Record<string, string>>;
  /**
   * `key-collision-answers`: `Model[column+column]`, a unique constraint of a
   * project's table on a key-like column → what a write that supplies a taken
   * value answers, and the project's file that decides it.
   */
  readonly answersOnCollision?: Readonly<Record<string, CollisionRow>>;
  /**
   * `authored-url-fields`: `Model.column` of a project's `String` column named
   * like a location (`url`, `href`, `*Url`, `link`, `target`, …) → how it is
   * protected and what validates it. A project row never answers for a column
   * the core's own list already holds.
   */
  readonly authoredUrls?: Readonly<Record<string, AuthoredUrlRow>>;
  /** `conditional-deletes`: `<file> :: <function>` → why this single-row delete must throw on a vanished row. */
  readonly bareDeletes?: Readonly<Record<string, string>>;
}

/** The folders a project's entries may name. */
export const PROJECT_PATHS = ["src/projects/", "test/projects/"] as const;

export const PROJECT_ENTRIES_FILE = "test/projects/guard-entries.ts";

const ROOT = join(import.meta.dirname, "../..");

/** The project's entries, or none when the file is not there (the core's case). */
export async function projectGuardEntries(): Promise<ProjectGuardEntries> {
  const path = join(ROOT, PROJECT_ENTRIES_FILE);
  if (!existsSync(path)) return {};
  const loaded = (await import(pathToFileURL(path).href)) as { default?: ProjectGuardEntries };
  if (loaded.default === undefined) {
    throw new Error(`${PROJECT_ENTRIES_FILE} has no default export of the project's entries.`);
  }
  return loaded.default;
}

/** The entries of `list` naming a file outside the project's folders. */
export function outsideTheProject(list: Readonly<Record<string, string>> | undefined): string[] {
  return Object.keys(list ?? {}).filter(
    (key) => !PROJECT_PATHS.some((folder) => key.startsWith(folder)),
  );
}

/**
 * The project's collision answers that decide for the core: a constraint the
 * core's own list answers, or an answer decided in a file outside the
 * project's folders. A project answers for its own tables, from its own code.
 */
export function collisionAnswersOutsideTheProject(
  rows: Readonly<Record<string, CollisionRow>> | undefined,
  coreConstraints: ReadonlySet<string>,
): string[] {
  return Object.entries(rows ?? {})
    .filter(
      ([id, row]) =>
        coreConstraints.has(id) ||
        (row.decidedIn !== undefined &&
          !PROJECT_PATHS.some((folder) => row.decidedIn!.startsWith(folder))),
    )
    .map(([id]) => id);
}
