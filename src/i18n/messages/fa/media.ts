/** Persian catalog — media / uploads (M27 T27.9 batch D). */
export const faMedia: Readonly<Record<string, string>> = {
  "media.file_is_not_a_valid_svg": "فایل یک SVG معتبر نیست.",
  "media.svg_with_a_doctype_or_entity": "SVG با اعلان DOCTYPE یا ENTITY مجاز نیست.",
  "media.asset_not_found": "فایل پیدا نشد.",
  "media.could_not_read_image_dimensions": "ابعاد تصویر خوانده نشد.",
  "media.file_required": "یک فایل الزامی است.",
  "media.media_not_found": "رسانه پیدا نشد.",
  // Storage locations (#158).
  // The storage surface of the panel (#158).
  "storage.instance_only":
    "ذخیره‌سازی برای کل سامانه تنظیم می‌شود؛ فقط اپراتوری که از طرف کل سامانه کار می‌کند می‌تواند آن را ببیند یا تغییر دهد.",
  "storage.endpoint_invalid":
    "{field} باید نشانی http یا https باشد، بدون اطلاعات ورود، پرسش یا بخش، و نه نشانی محلیِ پیوند.",
  "storage.location_name_invalid":
    "«{name}» نمی‌تواند نام محل ذخیره‌سازی باشد: از حروف کوچک لاتین، رقم و زیرخط استفاده کنید، با حرف شروع کنید و «local» نباشد.",
  "storage.location_name_taken":
    "محل ذخیره‌سازی‌ای به نام «{name}» از قبل در پنل پیکربندی شده است.",
  "storage.location_not_found": "محل ذخیره‌سازی‌ای با این نام پیکربندی نشده است.",
  "storage.location_keeps_copies":
    "«{name}» پیش‌تر محل نسخهٔ آینه بوده و هنوز نسخه‌هایی از فایل‌ها دارد. تا این محل هست، هر فایلی که حذف شود از آنجا هم حذف می‌شود؛ پس از برداشتن آن، نسخهٔ فایل‌هایی که بعداً حذف شوند، از جمله فایل‌های کسی که اطلاعاتش پاک شده، همان‌جا می‌ماند. ابتدا آن را نزد ارائه‌دهندهٔ ذخیره‌سازی خالی کنید، سپس تأیید کنید.",
  "storage.location_holds_objects":
    "فایل‌هایی در «{name}» ذخیره شده‌اند؛ پس باکت و نشانی آن تغییر نمی‌کند و حذف نمی‌شود. ابتدا فایل‌ها را با مهاجرت ذخیره‌سازی منتقل کنید.",
  "storage.location_receives_private_files":
    "«{name}» فایل‌های خصوصی دارد یا دریافت می‌کند؛ پس نمی‌توان آن را عمومی اعلام کرد.",
  "storage.location_in_use": "«{name}» هنوز {by} است. ابتدا محل دیگری برای آن انتخاب کنید.",
  "storage.location_use.active": "محل ذخیرهٔ فایل‌های تازه",
  "storage.location_use.private": "محل ذخیرهٔ فایل‌های خصوصی",
  "storage.location_use.fallback": "محل جایگزین",
  "storage.location_use.mirror": "محل نسخهٔ آینه",
  "storage.location_use.upload_policies": "مقصد یک سیاست بارگذاری",
  "storage.location_in_migration":
    "یک جابه‌جایی فایل‌ها هنوز با «{name}» کار دارد. صبر کنید تا تمام شود، یا آن را لغو کنید.",
  "storage.credentials_pair": "شناسهٔ کلید دسترسی و کلید مخفی را با هم بفرستید.",
  "storage.not_initialised":
    "وضعیت ذخیره‌سازی هنوز نوشته نشده است. یک بار `quarkino upgrade` را اجرا کنید.",
  "storage.migration_same_store":
    "مبدأ و مقصد یک فضای ذخیره‌سازی‌اند (یک پوشه، یا یک نشانی و یک باکت). چیزی جابه‌جا نمی‌شود و پاک‌کردن مبدأ پس از آن تنها نسخه را پاک می‌کند.",
  "storage.migration_private_to_public":
    "«{name}» برای همه خواندنی است و مبدأ فایل‌های خصوصی دارد. مقصدی خصوصی انتخاب کنید.",
  "storage.migration_in_progress":
    "یک جابه‌جایی میان محل‌های ذخیره‌سازی در صف یا در حال اجراست. تا پایانش صبر کنید یا آن را لغو کنید.",
  "storage.migration_unknown_table":
    "فایل‌ها در جدول‌هایی ثبت شده‌اند که جابه‌جایی راه جابه‌جا کردنشان را نمی‌داند ({tables}). چیزی آغاز نشد.",
  "storage.migration_not_found": "جابه‌جایی ذخیره‌سازی با این شناسه وجود ندارد.",
  "storage.migration_not_running":
    "این جابه‌جایی دیگر در صف یا در حال اجرا نیست: وضعیتش «{status}» است.",
  "storage.migration_status.QUEUED": "در صف شروع",
  "storage.migration_status.RUNNING": "هنوز در حال اجرا",
  "storage.migration_status.COMPLETED": "کامل",
  "storage.migration_status.FAILED": "ناموفق",
  "storage.migration_status.CANCELLED": "لغوشده",
  "storage.migration_status.DRY_RUN": "آزمایشی",
  "storage.migration_not_completed":
    "مبدأ یک جابه‌جایی فقط وقتی پاک می‌شود که آن جابه‌جایی تمام شده باشد، چه کامل، چه ناموفق و چه لغوشده، و آزمایشی نبوده باشد. این یکی {status} است.",
  "storage.source_deletion_requested":
    "پاک‌کردن نسخه‌های مبدأ این جابه‌جایی پیش‌تر درخواست شده است.",
  "storage.source_in_use":
    "«{name}» هنوز {by} است. پیش از پاک‌کردن نسخه‌هایش محل دیگری برای آن انتخاب کنید.",
  "storage.window_location_invalid": "«{name}» نمی‌تواند محل {role} باشد: محل فعال است.",
  "storage.mirror_public":
    "«{name}» برای همه خواندنی است و نمی‌تواند نسخهٔ دوم فایل‌های خصوصی باشد.",
  "storage.migration_unrecorded":
    "برخی فایل‌های ذخیره‌شده هنوز محل خود را ثبت نکرده‌اند. یک بار `quarkino upgrade` را اجرا کنید و دوباره تلاش کنید.",
  "storage.migration_activate_not_active":
    "تنها از محل فعال می‌توان به محل دیگری رفت: محل فعال «{active}» است، نه «{name}». فایل‌ها را بدون جابه‌جایی محل فعال منتقل کنید یا از محل فعال جابه‌جا کنید.",
  "storage.migration_activate_public":
    "«{name}» برای همه خواندنی است: رفتن به آن فایل‌های خصوصی را به آنجا می‌فرستد. نخست برای فایل‌ها و سیاست‌های بارگذاری خصوصی محلی خصوصی برگزینید.",
  "media.asset_moving":
    "این فایل در حال جابه‌جایی به محل ذخیره‌سازی دیگری است. چند لحظه دیگر دوباره تلاش کنید.",
  "storage.private_location_public":
    "«{name}» به‌صورت عمومی خواندنی است؛ پس نمی‌تواند فایل‌های خصوصی و اسناد تولیدشده را نگه دارد.",
  "media.private_on_public_location":
    "این فایل خصوصی است و محل ذخیره‌سازی «{location}» به‌صورت عمومی خواندنی است: هر کسی که نشانی فایل را داشته باشد، بدون ورود به حساب آن را می‌خواند. این سیاست بارگذاری را به محلی خصوصی بفرستید یا باکت را خصوصی اعلام کنید.",
  "media.media_variant_not_found": "نسخهٔ رسانه پیدا نشد.",
  "media.refusal_page_title": "این فایل باز نشد",
  "media.refusal_page_try_again": "تلاش دوباره",
  "media.private_link_invalid": "این پیوند معتبر نیست یا منقضی شده است. پیوند تازه‌ای بخواهید.",
  "media.private_link_case_document": "سند پرونده از خود پرونده و با پیوند یک‌بارمصرف باز می‌شود.",
  "media.private_link_opened_elsewhere": "این فایل از رکوردی که به آن تعلق دارد باز می‌شود.",
  "media.private_link_public_file": "این فایل عمومی است؛ از نشانی معمول آن استفاده کنید.",
  "media.scanning_off":
    "بررسی بدافزار فایل‌ها خاموش است، برای همین این فایل بررسی نمی‌شود. ابتدا آن را در تنظیمات روشن کنید.",
  "media.rescan_not_needed":
    "فقط فایلی را می‌توان دوباره بررسی کرد که بررسی‌اش ناموفق بوده یا هرگز بررسی نشده است.",
  "media.private_link_being_checked": "این فایل هنوز در حال بررسی است. کمی بعد دوباره تلاش کنید.",
  "media.private_link_not_recorded":
    "این فایل داده شخصی دارد و باز شدن آن ثبت نشد، بنابراین باز نشد. کمی بعد دوباره تلاش کنید.",
  "media.private_link_withheld":
    "این فایل در بررسی پذیرفته نشده یا بررسی آن ممکن نبوده است، برای همین در اختیار کسی گذاشته نمی‌شود.",
  "media.expected_multipart": "انتظار بارگذاری فایل (multipart/form-data) می‌رفت.",
  "media.file_too_large": "فایل بارگذاری‌شده بیش از حد بزرگ است.",
  // پیام‌های پویا (دارای جانشین) رسانه (M27 T27.9b).
  "media.unsupported_image_type": "نوع تصویر پشتیبانی‌نشده: {type}",
  "media.image_too_large": "تصویر از محدودیت {mb} مگابایت فراتر است.",
  "media.image_undecodable":
    "این تصویر تا انتها خوانده نشد — به نظر ناقص می‌رسد. دوباره بارگذاری کنید.",
  "media.image_dimensions_too_large":
    "ابعاد تصویر از {max} پیکسل فراتر است (دریافت‌شده {width}×{height}).",
  "media.video_too_large": "ویدیو از محدودیت {mb} مگابایت فراتر است.",
  "media.unsupported_video_type": "نوع ویدیوی پشتیبانی‌نشده: {type}",
  "media.svg_too_large": "SVG از محدودیت {kb} کیلوبایت فراتر است.",
  // فرادادهٔ کتابخانه (#1470 D3).
  "media.metadata_locale_not_enabled":
    "این زبان در اینجا فعال نیست، پس متنی به آن زبان به هیچ‌کس نمایش داده نمی‌شود.",
  "media.folder_and_unfiled": "یا یک پوشه را بخواهید یا فایل‌های بدون پوشه را، نه هر دو را.",
};
