/** Persian catalogue: the exporters' and importers' names, descriptions and columns, as the catalogues show them (#20 D14). A file keeps the English header. */
export const faKernelTransferLabels: Readonly<Record<string, string>> = {
  "kernel_transfer.export.geo_divisions.description":
    "مکان‌هایی که یک اپراتور از صفحه‌گسترده بارگذاری کرده، هر کدام یک ردیف، والدها نخست: کلید، والد، سطح، نام به انگلیسی و به هر زبان فعال دیگر، کد ISO یک استان، و مختصات. فایل را ویرایش کنید و دوباره درون‌ریزی کنید: کلید است که یک مکان را نام می‌برد.",
  "kernel_transfer.export.geo_divisions.label": "مکان‌ها",
  "kernel_transfer.export.system_audit_logs.description":
    "ردپای رویدادها، یک ردیف برای هر رویداد، از قدیمی‌ترین، با همان محدودسازی‌های فهرست: بر پایهٔ کنش، نوع هدف، انجام‌دهنده و تاریخ. انجام‌دهنده، اپراتورِ جانشین و فراداده ستون‌های شخصی‌اند.",
  "kernel_transfer.export.system_audit_logs.label": "گزارش رویدادها",
  "kernel_transfer.field.acting_operator_id": "شناسهٔ اپراتورِ جانشین",
  "kernel_transfer.field.action": "کنش",
  "kernel_transfer.field.actor_id": "شناسهٔ انجام‌دهنده",
  "kernel_transfer.field.entry_id": "شناسهٔ رویداد",
  "kernel_transfer.field.iso_code": "کد ISO",
  "kernel_transfer.field.key": "کلید",
  "kernel_transfer.field.latitude": "عرض جغرافیایی",
  "kernel_transfer.field.level": "سطح",
  "kernel_transfer.field.longitude": "طول جغرافیایی",
  "kernel_transfer.field.metadata": "فراداده",
  "kernel_transfer.field.name": "نام",
  "kernel_transfer.field.organisation": "سازمان",
  "kernel_transfer.field.parent": "والد",
  "kernel_transfer.field.recorded_at": "زمان ثبت",
  "kernel_transfer.field.target_id": "شناسهٔ هدف",
  "kernel_transfer.field.target_type": "نوع هدف",
  "kernel_transfer.import.geo_divisions.description":
    "مکان‌های خودتان را از صفحه‌گسترده بارگذاری کنید: استان‌ها، شهرها، شهرک‌ها و محله‌ها، هر کدام با کلیدی از خودتان، کلید والدش (یا کد یک کشور، کد ISO یک استان یا کلید یک بسته)، سطحش، نامش به انگلیسی و به هر زبان فعال دیگر، و هر جا دانسته است، کد ISO استان و مختصات. درون‌ریزی دوباره بر پایهٔ کلید به‌روز می‌کند، و مکانی را که از آن پس در پنل ویرایش شده همان‌گونه رها می‌کند. استانی که کد ISO آن از پیش در درخت هست به همان استان بسته می‌شود: تا وقتی نامی به زبان‌های دیگر ندارد نام‌های فایل را می‌گیرد، و نام انگلیسی و مختصات خودش را نگه می‌دارد.",
  "kernel_transfer.import.geo_divisions.label": "مکان‌ها",
};
