/** Persian catalog — upload policies and attachments (M36). */
export const faUploadPolicy: Readonly<Record<string, string>> = {
  "upload_policy.not_found": "چنین سیاست بارگذاری‌ای وجود ندارد.",
  "upload_policy.key_taken": "سیاست بارگذاری با کلید «{key}» از قبل وجود دارد.",
  "upload_policy.key_invalid":
    "«{key}» کلید معتبری نیست. از حروف کوچک انگلیسی، رقم و زیرخط استفاده کنید و با حرف آغاز کنید.",
  "upload_policy.name_required": "سیاست بارگذاری به یک نام نیاز دارد.",
  "upload_policy.system_policy_undeletable": "سیاست «{key}» بخشی از سامانه است و حذف نمی‌شود.",
  "upload_policy.in_use_by_fields":
    "{count} فیلد هنوز به این سیاست اشاره می‌کنند: {fields}. نخست آن‌ها را به سیاست دیگری ببرید.",
  "upload_policy.size_not_integer": "{field} باید عددی صحیح از بایت و نامنفی باشد.",
  "upload_policy.files_range_inverted":
    "سیاست نمی‌تواند حداکثر {max} فایل بپذیرد در حالی که دست‌کم {min} فایل می‌خواهد.",
  "upload_policy.max_files_too_small": "سیاست باید دست‌کم یک فایل بپذیرد.",
  "upload_policy.max_bytes_required": "سیاست بارگذاری به بیشینهٔ اندازه نیاز دارد.",
  "upload_policy.max_bytes_too_small": "بیشینهٔ اندازه باید دست‌کم یک بایت باشد.",
  "upload_policy.bytes_range_inverted":
    "سیاست نمی‌تواند حداکثر {max} بایت بپذیرد در حالی که دست‌کم {min} بایت می‌خواهد.",
  "upload_policy.mime_invalid": "«{value}» نوع رسانه نیست. آن را به شکل «type/subtype» بنویسید.",
  "upload_policy.extension_invalid": "«{value}» پسوند فایل معتبری نیست.",
  "upload_policy.kind_unknown": "«{value}» گونه‌ای از دارایی نیست.",
  "upload_policy.kind_max_bytes_invalid": "محدودیت اندازه به تفکیک گونه باید یک شیء باشد.",
  "upload_policy.rendition_set_invalid": "مجموعهٔ نسخه‌ها باید یک شیء باشد.",
  "upload_policy.rendition_invalid": "نسخهٔ {value} معتبر نیست.",
  "upload_policy.rendition_name_invalid":
    "«{value}» نام معتبری برای نسخه نیست. از حروف کوچک انگلیسی، رقم و زیرخط استفاده کنید.",
  "upload_policy.too_many_renditions": "یک سیاست حداکثر می‌تواند {max} نسخه اعلام کند.",
  "upload_policy.rendition_too_large": "هر نسخه حداکثر می‌تواند {max} پیکسل در هر ضلع باشد.",
  "upload_policy.unknown_key": "سیاست بارگذاری‌ای با کلید «{key}» وجود ندارد.",
  "upload_policy.config_not_supported": "فیلد «{type}» تنظیمات بارگذاری نمی‌پذیرد.",

  "upload.too_large": "این فایل از {mb} مگابایتی که این سیاست اجازه می‌دهد بزرگ‌تر است.",
  "upload.too_large_kb": "این فایل از {kb} کیلوبایتی که این سیاست اجازه می‌دهد بزرگ‌تر است.",
  "upload.too_large_bytes": "این فایل از {bytes} بایتی که این سیاست اجازه می‌دهد بزرگ‌تر است.",
  "upload.too_small": "این فایل کوچک‌تر از چیزی است که این سیاست می‌پذیرد.",
  "upload.type_not_allowed": "فایل‌های نوع «{type}» اینجا پذیرفته نمی‌شوند.",
  "upload.extension_not_allowed": "فایل‌های با پسوند «.{value}» اینجا پذیرفته نمی‌شوند.",
  "upload.kind_not_allowed": "این گونه از فایل اینجا پذیرفته نمی‌شود.",
  "upload.content_mismatch": "محتوای فایل با نوعی که ادعا می‌کند هم‌خوانی ندارد.",
  "upload.too_few_files": "دست‌کم {min} فایل لازم است.",
  "upload.too_many_files": "اینجا حداکثر {max} فایل می‌توان بارگذاری کرد.",

  "upload.over_request_ceiling":
    "این فایل از {mb} مگابایتی که یک درخواست می‌تواند حمل کند بزرگ‌تر است.",
  "upload.over_request_ceiling_kb":
    "این فایل از {kb} کیلوبایتی که یک درخواست می‌تواند حمل کند بزرگ‌تر است.",
  "upload.over_request_ceiling_bytes":
    "این فایل از {bytes} بایتی که یک درخواست می‌تواند حمل کند بزرگ‌تر است.",
  "upload.malformed_multipart": "این بارگذاری به‌عنوان ارسال فایل خوانده نشد.",
  "upload.too_many_parts":
    "این بارگذاری بیش از تعداد بخش‌هایی که یک درخواست می‌تواند داشته باشد را حمل می‌کرد.",

  "attachment.group_undeclared": "«{group}» نقش رسانه‌ای اعلام‌شده برای {ownerType} نیست.",
  "attachment.owner_type_unknown": "«{ownerType}» هیچ نقش رسانه‌ای اعلام‌شده‌ای ندارد.",
  "attachment.duplicate": "این فایل هم‌اکنون در همین نقش اینجا پیوست شده است.",
  "attachment.asset_still_attached":
    "این فایل در {count} جا استفاده شده است. نخست آن‌ها را بردارید یا با اجبار حذف کنید.",

  "attachment.field_set_missing":
    "شکل «{group}» از مجموعه‌فیلد «{fieldSet}» می‌آید که موجود یا فعال نیست.",
  "attachment.metadata_invalid": "اطلاعات تکمیلی این پیوست معتبر نیست.",

  "upload_policy.storage_target_invalid":
    "«{target}» نام معتبری برای مقصد ذخیره‌سازی نیست: تنها حروف کوچک انگلیسی، رقم و زیرخط، با شروع از یک حرف.",
  "upload_policy.storage_target_unknown":
    "مقصد ذخیره‌سازی با نام «{target}» روی این سامانه پیکربندی نشده است. متغیرهای MEDIA_TARGET_* آن را تنظیم کنید یا مقصد را خالی بگذارید تا مقصد پیش‌فرض استفاده شود.",
  "upload_policy.private_on_public_target":
    "یک سیاست خصوصی نمی‌تواند فایل‌هایش را در «{target}» ذخیره کند: آن باکت به‌صورت عمومی خواندنی پیکربندی شده و هر کسی که نشانی فایل را داشته باشد، بدون ورود به حساب آن را می‌خواند.",
};
