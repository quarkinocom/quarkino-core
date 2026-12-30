/** Persian catalog — AJV request-validation field messages (M27 T27.5). */
export const faValidation: Readonly<Record<string, string>> = {
  "validation.required": "این فیلد الزامی است.",
  "validation.setting_named": "«{name}»",
  "validation.setting_row": "ردیف {row} از «{list}»",
  "validation.setting_in_row": "«{name}» در ردیف {row} از «{list}»",
  "validation.type": "باید {type} باشد.",
  "validation.minLength": "باید حداقل {limit} کاراکتر باشد.",
  "validation.maxLength": "باید حداکثر {limit} کاراکتر باشد.",
  "validation.minItems": "باید حداقل {limit} مورد داشته باشد.",
  "validation.maxItems": "باید حداکثر {limit} مورد داشته باشد.",
  "validation.minimum": "باید حداقل {limit} باشد.",
  "validation.maximum": "باید حداکثر {limit} باشد.",
  "validation.enum": "باید یکی از این مقادیر باشد: {allowed}.",
  "validation.pattern": "قالب نامعتبری دارد.",
  "validation.format": "باید یک {format} معتبر باشد.",
  "validation.additionalProperties": "فیلد ناشناخته.",
  "validation.invalid": "مقدار نامعتبر.",
  // The JSON-schema types and formats `validation.type` and `validation.format`
  // name, in the reader's words (#221).
  "validation.type_name.string": "متن",
  "validation.type_name.number": "عدد",
  "validation.type_name.integer": "عدد صحیح",
  "validation.type_name.boolean": "درست یا نادرست",
  "validation.type_name.object": "شیء",
  "validation.type_name.array": "فهرست",
  "validation.type_name.null": "خالی",
  "validation.format_name.date": "تاریخ",
  "validation.format_name.date_time": "تاریخ و ساعت",
  "validation.format_name.time": "ساعت",
  "validation.format_name.email": "نشانی ایمیل",
  "validation.format_name.uri": "نشانی وب",
  "validation.format_name.uuid": "شناسه",
  "validation.format_name.binary": "فایل",
  "validation.failed": "برخی فیلدها نیاز به بررسی دارند.",
  "validation.credential_in_plaintext_settings":
    "تنظیمات به‌صورت متن ساده ذخیره و نمایش داده می‌شود، بنابراین اطلاعات محرمانه جای آن نیست. {fields} را در بخش اطلاعات محرمانه وارد کنید که رمزنگاری می‌شود و هرگز بازخوانده نمی‌شود.",
  // A config field the instance writes for itself (M81 review A2): a bot's
  // webhook secret, made by `chat:webhook:set`.
  "validation.system_owned": "این مقدار را سامانه می‌نویسد و از اینجا قابل تغییر نیست.",

  // What a filter or a widget option had to be: the end of a sentence that names it.
  "validation.value_rule.boolean": "باید بله یا خیر باشد",
  "validation.value_rule.string": "باید متن باشد",
  "validation.value_rule.number": "باید عدد باشد",
  "validation.value_rule.integer": "باید عدد صحیح باشد",
  "validation.value_rule.one_of": "باید یکی از این‌ها باشد: {allowed}",
  "validation.value_rule.minimum": "باید {limit} یا بیشتر باشد",
  "validation.value_rule.maximum": "باید {limit} یا کمتر باشد",
};
