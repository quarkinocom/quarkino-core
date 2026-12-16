/** Persian catalog — AJV request-validation field messages (M27 T27.5). */
export const faValidation: Readonly<Record<string, string>> = {
  "validation.required": "این فیلد الزامی است.",
  "validation.type": "باید از نوع {type} باشد.",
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
  "validation.failed": "برخی فیلدها نیاز به بررسی دارند.",
  "validation.credential_in_plaintext_settings":
    "تنظیمات به‌صورت متن ساده ذخیره و نمایش داده می‌شود، بنابراین اطلاعات محرمانه جای آن نیست. {fields} را به فیلد credentials منتقل کنید که رمزنگاری می‌شود و هرگز بازخوانده نمی‌شود.",
  // A config field the instance writes for itself (M81 review A2): a bot's
  // webhook secret, made by `chat:webhook:set`.
  "validation.system_owned": "این مقدار را سامانه می‌نویسد و از اینجا قابل تغییر نیست.",
};
