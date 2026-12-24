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
  "transfer.import.division.skip.unchanged":
    "این مکان همین حالا همان چیزی را دارد که این ردیف می‌گوید: چیزی برای تغییر نیست.",
  "transfer.import.division.skip.edited":
    "این مکان پس از آنکه فایلی آن را نوشت در پنل ویرایش شده است و مقدار پنل نگه داشته می‌شود.",
  "transfer.import.division.skip.own_names":
    "این مکان پیش از آنکه فایلی آن را نام ببرد وجود داشت و نام‌های خودش را نگه می‌دارد؛ این ردیف فقط کلیدش را به آن داد.",
  "transfer.import.division.skip.deleted":
    "این مکان پس از آنکه فایلی آن را ساخت در پنل حذف شده است و فایل آن را برنمی‌گرداند.",
  "transfer.import.division.skip.deleted_with_parent":
    "این مکان همراه با مکان بالاتر از خود در پنل حذف شده است و فایل هیچ‌کدام را برنمی‌گرداند.",
  "transfer.import.division.skip.adopted":
    "یک بستهٔ تقسیمات این مکان را به عهده گرفته و کلیدش اکنون از آن بسته است. مکان را در پنل ویرایش کنید.",
  // --- an apply refused before it starts ----------------------------------
  "transfer.import.division.blocking_apply":
    "حالت همه یا هیچ این {rows} مکان را در یک تراکنش اعمال می‌کند و بیش از {limit} ردیف، درخت مکان‌ها را بیش از آنچه یک مشتری باید منتظر بماند نگه می‌دارد: تا پایان آن، ویرایش مکان‌ها و ثبت نشانی مشتریان در مکانی که نام یا کلیدش را تغییر می‌دهد منتظر می‌مانند. در حالت بهترین تلاش اعمال کنید که هر ردیف را جداگانه ثبت می‌کند، یا آن را در زمانی کم‌رفت‌وآمد اجرا کنید و تأیید کنید که می‌دانید مسدود می‌کند.",
};
