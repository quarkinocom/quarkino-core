/**
 * کاتالوگ فارسی — ورود تقسیمات: مکان‌های خود اپراتور، از یک صفحه‌گسترده.
 */
export const faDivisionImports: Readonly<Record<string, string>> = {
  "transfer.import.division.key_required":
    "هر مکان یک کلید لازم دارد: کلید است که آن را در فایل نام می‌برد.",
  "transfer.import.division.key_invalid":
    "«{value}» کلید نیست: از حروف کوچک لاتین، رقم، «.»، «_» یا «-» تا ۶۴ نویسه استفاده کنید.",
  "transfer.import.division.duplicate_key":
    "کلید «{value}» در ردیفی پیش‌تر در همین فایل آمده است. هر کلید یک مکان را نام می‌برد.",
  "transfer.import.division.level_invalid":
    "«{value}» سطح نیست: از PROVINCE، CITY، TOWN یا NEIGHBOURHOOD استفاده کنید.",
  "transfer.import.division.parent_required":
    "هر مکان یک والد لازم دارد: کلید یک مکان، کد کشور (IR)، کد ISO یک استان (IR-23) یا کلید یک بسته.",
  "transfer.import.division.parent_is_self": "یک مکان نمی‌تواند والد خودش باشد («{value}»).",
  "transfer.import.division.unknown_parent":
    "مکانی با نام «{value}» نیست: مکانی در ردیف‌های پیشین، مکانی که در درخت هست، یا یک کد کشور را نام ببرید.",
  "transfer.import.division.level_not_deeper":
    "هر مکان پایین‌تر از سطح والدش است و شهرک زیر شهر قرار نمی‌گیرد (سطح / سطح والد: {value}).",
  "transfer.import.division.level_above_children":
    "زیر این مکان مکان‌هایی هست که دیگر پایین‌تر از {value} نخواهند بود.",
  "transfer.import.division.name_required": "هر مکان یک نام انگلیسی لازم دارد.",
  "transfer.import.division.name_too_long": "هر نام حداکثر {value} نویسه است.",
  "transfer.import.division.name_required_in_locale":
    "مکانی در این کشور به نامی در این زبان ({value}) نیاز دارد. اگر ستون آن نیست، زبان را فعال کنید.",
  "transfer.import.division.name_taken":
    "مکان دیگری زیر همین والد، که کلید دیگری یا یک بسته آن را نام می‌برد، از پیش «{value}» نام دارد.",
  "transfer.import.division.iso_invalid":
    "«{value}» کد ISO مجاز برای این مکان نیست: فقط استان کد ISO دارد و با کد کشورش آغاز می‌شود.",
  "transfer.import.division.iso_taken":
    "استانی با کد ISO «{value}» را کلید دیگری یا یک بسته از پیش نام می‌برد.",
  "transfer.import.division.coordinate_out_of_range":
    "«{value}» خارج از محدوده است: عرض جغرافیایی بین ‎-90 و 90 و طول جغرافیایی بین ‎-180 و 180 است.",
};
