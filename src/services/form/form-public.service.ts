import { findPublicForm } from "../../repositories/form/form.repository.js";
import { toPublicFormDTO } from "./mappers.js";
import { loadOneEntityTranslations } from "../i18n/translation-store.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { mergeRecord } from "../../i18n/translatable.js";
import { formTranslatable } from "./form.translatables.js";
import { NotFoundError } from "../../utils/app-error.js";
import type { PublicFormDTO } from "../../models/form/form.types.js";

/**
 * The public form definition the frontend renders. Only PUBLISHED forms are
 * exposed — a DRAFT or DISABLED form 404s exactly like a non-existent slug, so
 * unpublished forms can't be discovered. `title`/`description` are localized for
 * the requested locale (fallback default→base, never blank; M28 T28.8).
 */
export async function getPublishedForm(
  slug: string,
  locale = "en",
  /** The storefront's organisation, or null for the whole instance (#1106, F-056). */
  storefront: string | null = null,
): Promise<PublicFormDTO> {
  const form = await findPublicForm(slug, storefront);
  if (!form) throw new NotFoundError({ messageKey: "form.form_not_found" });
  const [translations, defaultLocale] = await Promise.all([
    loadOneEntityTranslations("form", form.id),
    getDefaultLocale(),
  ]);
  const localized = mergeRecord(form, translations, formTranslatable.fields, locale, defaultLocale);
  return toPublicFormDTO(localized);
}
