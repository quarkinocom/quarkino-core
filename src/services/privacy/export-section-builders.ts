import { composedDerived } from "../../modules/composed.js";

/**
 * A section of a person's copy of their data that a module renders from its
 * own tables (#182).
 *
 * The kernel's bundle is hand-written, field by field, so that a password hash
 * never reaches a download by a spread. A module's tables are the module's to
 * read, so the module writes its section the same way and hands the kernel the
 * builder; the kernel never reads the table.
 *
 * Every KNOWN unit's builders run, enabled or not, as `erasureDischargeSteps`
 * do: a module that is off still has its tables, and the person's rows in
 * them are still theirs.
 */
export interface ExportSectionBuilder {
  /** The bundle's section this renders, as the unit's models name it (`exportSection`). */
  readonly section: string;
  readonly description: string;
  build(subject: ExportSubject): Promise<unknown>;
}

/** Whose copy it is. */
export interface ExportSubject {
  readonly id: string;
  /** As stored; null for an account without one. */
  readonly email: string | null;
  /**
   * Whether the account proved `email` (F-089, #182 C12). A section that holds
   * a guest's rows by an address reaches them only where it was proved, as
   * `export-records.ts` does for a guest's orders. Absent is not proved.
   */
  readonly emailVerified?: boolean;
}

const SECTION = /^[a-z][A-Za-z0-9]*$/;

export function defineExportSectionBuilder(builder: ExportSectionBuilder): ExportSectionBuilder {
  const name = `Export section builder "${String(builder?.section)}"`;
  if (typeof builder?.section !== "string" || !SECTION.test(builder.section)) {
    throw new Error(`${name}: its section must be a camelCase key of the bundle, as support.`);
  }
  if (typeof builder.description !== "string" || builder.description.trim() === "") {
    throw new Error(`${name} has no description.`);
  }
  if (typeof builder.build !== "function") throw new Error(`${name} has nothing to build.`);
  return Object.freeze({ ...builder });
}

const BUILDERS = composedDerived<ExportSectionBuilder, readonly ExportSectionBuilder[]>(
  "exportSectionBuilders",
  (entries) => entries,
);

/**
 * The builders to run for a person's copy: every unit's the process KNOWS,
 * enabled or not, in composition order. Refused where nothing is composed.
 */
export function exportSectionBuilders(): readonly ExportSectionBuilder[] {
  return BUILDERS.every;
}
