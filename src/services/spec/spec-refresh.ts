import { bustSpecForm } from "../../lib/cache/spec-cache.js";
import { bustPageDependency } from "../content/content-page.service.js";

/**
 * A write to a form's structure: its cached skeleton, and every composed page
 * that embeds the sheet (F-359). Both, because the page cache holds the sheet's
 * labels, units and options as of the time it was composed.
 */
export async function refreshSpecForm(formKey: string): Promise<void> {
  await bustSpecForm(formKey);
  await bustPageDependency("spec_form", formKey);
}
