/** Persian catalogue: the exporters' and importers' names, descriptions and columns, as the catalogues show them (#20 D14). A file keeps the English header. */
export const faContentTransfer: Readonly<Record<string, string>> = {
  "content_transfer.export.content_entries.description":
    "نوشته‌های یک نوع محتوا، با فیلدهای خودِ آن نوع به‌عنوان ستون. انتخاب نوع محتوا لازم است: ستون‌های یک نوشته ستون‌های نوع آن‌اند، و اجتماع همهٔ نوع‌ها فایلی می‌شد که سرستون‌هایش با افزوده‌شدن فیلدی به نوعی نامربوط تغییر کند. فیلدهای گروه، گالری، آلبوم، تصویر و ویدئو عمداً نیستند: صفحه‌گسترده نمی‌تواند آن‌ها را نگه دارد و شناسهٔ یک فایل در سامانه‌ای دیگر معنایی ندارد. فیلدهای طبقه‌بندی، ارجاع و چندگزینه‌ای به‌صورت نامک‌ها و مقدارهایی نوشته می‌شوند که با «; » به هم پیوسته‌اند.",
  "content_transfer.export.content_entries.label": "نوشته‌ها",
  "content_transfer.export.seo_redirects.description":
    "هر قاعدهٔ تغییرمسیر، با نوع مقصد و شمار بازدیدها برای آگاهی و فقط‌خواندنی. برای ویرایش گروهی، فایل را دوباره درون‌ریزی کنید: مسیر مبدأ کلید است، و ردیفی که حلقهٔ تغییرمسیر بسازد با نام‌بردن زنجیره رد می‌شود.",
  "content_transfer.export.seo_redirects.label": "تغییرمسیرها",
  "content_transfer.field.content_type": "نوع محتوا",
  "content_transfer.field.enabled": "فعال",
  "content_transfer.field.hits": "بازدیدها",
  "content_transfer.field.locale": "زبان",
  "content_transfer.field.match_kind": "نوع تطبیق",
  "content_transfer.field.note": "یادداشت",
  "content_transfer.field.order": "ترتیب",
  "content_transfer.field.parent_slug": "نامک والد",
  "content_transfer.field.provenance": "خاستگاه",
  "content_transfer.field.published_at": "زمان انتشار",
  "content_transfer.field.slug": "نامک",
  "content_transfer.field.sort_order": "ترتیب",
  "content_transfer.field.source_path": "مسیر مبدأ",
  "content_transfer.field.status": "وضعیت",
  "content_transfer.field.status_code": "کد وضعیت",
  "content_transfer.field.target": "مقصد",
  "content_transfer.field.target_kind": "نوع مقصد",
  "content_transfer.field.title": "عنوان",
  "content_transfer.field.url_key": "کلید نشانی",
  "content_transfer.import.content_entries.description":
    "نوشته‌های یک نوع محتوا، که بر پایهٔ نوع، زبان و نامک یافته می‌شوند. سه‌تایی شناسه و کلید نشانی عمومی فقط‌خواندنی‌اند، و وضعیت و تاریخ انتشار هم (انتشار را در پنل انجام دهید)؛ فیلدهای خودِ نوع نوشتنی‌اند، و خانه‌های طبقه‌بندی و ارجاع نامک دارند نه شناسه. هرگز نوع محتوا، اصطلاح یا فیلدی نمی‌سازد، و به مشخصات، قیمت‌ها، بلوک‌ها یا فایل‌ها نمی‌رسد: خروجیِ جفتش برای هیچ‌کدام ستونی نمی‌دهد.",
  "content_transfer.import.content_entries.label": "نوشته‌ها",
  "content_transfer.import.seo_redirects.description":
    "قاعده‌های تغییرمسیر را از یک فایل گروهی بسازید و ویرایش کنید. مسیر مبدأ کلید است. ردیفی که حلقهٔ تغییرمسیر بسازد با نام‌بردن مقصدی که حلقه را می‌بندد رد می‌شود، و تغییرمسیری که کسی دستی نوشته هرگز بی‌صدا به جای دیگری برده نمی‌شود.",
  "content_transfer.import.seo_redirects.label": "تغییرمسیرها",
};
