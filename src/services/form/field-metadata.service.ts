import {
  groupsOf,
  localiseMetadataInput,
  NO_FIELD_LEVEL_QUERIES,
  toFieldMetadata,
  type ResourceFieldMetadata,
} from "../fields/metadata.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { findFormBySlugForOrg } from "../../repositories/form/form.repository.js";
import { toPublicFormDTO } from "./mappers.js";
import { NotFoundError } from "../../utils/app-error.js";

/**
 * A form's fields in the one field-metadata shape (M35 T35.3a). Engagement's
 * since M76 T76.2 (#1288), with its route; the shape, the builder and the
 * kernel's own surfaces are `services/fields/metadata*.ts`.
 */

export async function formFieldMetadata(
  slug: string,
  locale: string,
  /** The organisation the operator acts in; another's form is a 404 (#1117). */
  organizationId: string,
): Promise<ResourceFieldMetadata> {
  // An ADMIN surface (`/admin/field-metadata/...`): the panel describes a form
  // it is editing, which is a draft until the day it is not — its OWN form.
  const form = await findFormBySlugForOrg(slug, organizationId);
  if (!form) throw new NotFoundError({ messageKey: "form.form_not_found" });

  const dto = toPublicFormDTO(form);
  const ids = form.fields.map((assignment) => assignment.field.id);
  const defaultLocale = await getDefaultLocale();
  const bundle = await loadEntityTranslations("formField", ids);

  // One list, then the tabs it occupies — derived AFTER visibility and
  // permission have removed what this reader does not get (T58.7 AC 5).
  const fields = dto.fields.map((field, index) =>
    toFieldMetadata(
      localiseMetadataInput(
        {
          key: field.key,
          type: field.type,
          label: field.label,
          help: field.helpText,
          required: field.required,
          surface: "form",
          visibleWhen: field.visibleWhen,
          config: {
            ...(field.options ? { options: field.options } : {}),
            ...(field.minLength != null ? { minLength: field.minLength } : {}),
            ...(field.maxLength != null ? { maxLength: field.maxLength } : {}),
          },
        },
        bundle.get(ids[index] ?? "") ?? {},
        locale,
        defaultLocale,
      ),
      NO_FIELD_LEVEL_QUERIES,
    ),
  );
  return {
    surface: "form",
    resource: slug,
    fields,
    groups: groupsOf(fields),
  };
}
