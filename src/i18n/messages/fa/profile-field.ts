/** Persian catalog — profile field definitions (M35 T34.5a). */
export const faProfileField: Readonly<Record<string, string>> = {
  "profile_field.not_found": "چنین فیلد پروفایلی وجود ندارد.",
  "profile_field.key_taken": "فیلد پروفایلی با کلید «{key}» از قبل وجود دارد.",
  "profile_field.value_taken": "این {label} پیش‌تر برای شخص دیگری ثبت شده است.",
  "profile_field.existing_values_collide":
    "دو حساب یا بیشتر هم‌اکنون {label} یکسانی دارند، پس هنوز نمی‌توان آن را یکتا کرد.",
  "profile_field.still_answered":
    "{count} حساب هنوز به {label} پاسخ داده‌اند. به‌جای حذف، آن را بازنشسته کنید تا پاسخ‌ها بمانند.",
  "profile_field.config_invalid": "تنظیمات این فیلد باید یک شیء باشد.",
  "profile_field.config_not_supported": "فیلد «{type}» تنظیمات اضافه نمی‌پذیرد.",
  "profile_field.pattern_invalid":
    "الگو باید یک عبارت منظم معتبر با حداکثر ۲۰۰ نویسه باشد و فقط فیلد متن یا متن بلند آن را می‌پذیرد.",
  "profile_field.checksum_invalid":
    "رقم کنترل باید یکی از {algorithms} باشد و فقط فیلد متن یا متن بلند آن را می‌پذیرد.",
  "profile_field.config_invalid_at": "تنظیمات این فیلد در {at} معتبر نیست.",
  "profile_field.config_presentation_key":
    "تنظیمات فیلد می‌گوید چه چیزی پرسیده می‌شود، نه اینکه چگونه دیده شود. این‌ها را بردارید: {keys}.",
  "profile_field.not_asked": "این پرسش از این حساب پرسیده نشده است.",
  "profile_field.unknown_role": "نقشی با شناسهٔ «{id}» وجود ندارد.",
};
