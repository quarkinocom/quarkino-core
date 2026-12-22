import { findPublicForm } from "../../repositories/form/form.repository.js";
import { toPublicFormDTO } from "./mappers.js";
import type { FormWithFields } from "../../repositories/form/form.repository.js";
import { loadEntityTranslations, loadOneEntityTranslations } from "../i18n/translation-store.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { mergeRecord, resolveOptionLabels } from "../../i18n/translatable.js";
import { formFieldTranslatable, formTranslatable } from "./form.translatables.js";
import { parseOptions } from "./mappers.js";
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
  return toPublicFormDTO(await localizeFields(localized, locale, defaultLocale));
}

/**
 * The form's fields in the requested language (F-431): label, help text and the
 * LABELS of choices, each falling back requested → default → base like the
 * form's own copy. A choice's VALUE is what the submission records and is never
 * touched. A per-form `labelOverride` is that form's own wording and wins as it
 * does in the base language.
 */
async function localizeFields(
  form: FormWithFields,
  locale: string,
  defaultLocale: string,
): Promise<FormWithFields> {
  const bundle = await loadEntityTranslations(
    formFieldTranslatable.type,
    form.fields.map((a) => a.fieldId),
  );
  return {
    ...form,
    fields: form.fields.map((a) => {
      const own = bundle.get(a.fieldId) ?? {};
      const merged = mergeRecord(a.field, own, formFieldTranslatable.fields, locale, defaultLocale);
      const options = parseOptions(a.field.options);
      if (options) {
        const labels = resolveOptionLabels(
          Object.fromEntries(options.map((o) => [o.value, o.label])),
          own,
          "options",
          locale,
          defaultLocale,
        );
        merged.options = options.map((o) => ({
          value: o.value,
          label: labels[o.value] ?? o.label,
        }));
      }
      return { ...a, field: merged };
    }),
  };
}
