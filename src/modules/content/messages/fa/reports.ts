/** Persian catalogue: the reports' names, descriptions, columns, series and headings (#20 D14). */
export const faContentReports: Readonly<Record<string, string>> = {
  "content_report.catalog_block_usage.description":
    "هر نوع بلوکی که این سامانه عرضه می‌کند، با شمار جای‌گذاری‌هایش و شمار نوشته‌های جداگانه‌ای که در آن‌ها آمده است، از جمله نوع‌هایی که هیچ‌جا گذاشته نشده‌اند و این گزارش برای آن‌ها هست.\n\nاین دو شمار دو پرسش جدایند و تصمیم کنارگذاشتن به هر دو نیاز دارد: نوعی که یک بار در هر یک از صد صفحه آمده صد گفتگوست، و نوعی که صد بار در یک صفحه آمده یکی.\n\n⚠️ نوع بلوکی که در هر جایی گذاشته شده باشد حذف‌شدنی نیست. پایگاه داده آن را نمی‌پذیرد: شمار غیرصفر در این‌جا سلیقه نیست، همان چیزی است که میان نوع و حذفش ایستاده و باید نخست خالی شود.\n\nارقام ترکیب را همان‌گونه که اکنون هست توصیف می‌کنند، نه بازه را: بلوکی که دو سال پیش گذاشته شده و هنوز در صفحه است هنوز جلوی حذف را می‌گیرد.",
  "content_report.catalog_block_usage.label": "کاربرد انواع بلوک",
  "content_report.content_reading_depth.description":
    "چه سهمی از خوانندگان به پایان یک نوشته می‌رسند، برای هر نوشته و هر زبان.\n\nنرخ به‌پایان‌رسیدن است، نه میانگین عمق. خواندن دوقله‌ای است (خوانندگان زود می‌روند یا تا پایان می‌خوانند) و میانگین چنین جمعیتی میانه‌ای را گزارش می‌کند که کسی تجربه نکرده است. این نرخ به پرسش ویراستار پاسخ می‌دهد: آیا این را تا پایان می‌خوانند؟\n\nخوانده‌شدن‌های انسانی‌ای را می‌شمارد که عمقی گزارش کرده‌اند. خوانده‌شدنی که برنامه شناخته شده کنار گذاشته می‌شود، و آنچه هرگز دسته‌بندی نشده انسانی شمرده نمی‌شود. عمق تنها وقتی هست که مرورگر خواننده نشانه‌ای فرستاده باشد، پس نمونه از شمار بازدیدها کوچک‌تر است و این تفاوت پوشش همین اندازه‌گیری است.\n\nزیر کف اعلام‌شدهٔ نمونه، نرخ پنهان می‌شود؛ شمار نمونه همیشه نشان داده می‌شود، تا «خوانندهٔ بسیار کم» از «کسی تا پایان نخواند» جدا بماند.",
  "content_report.content_reading_depth.label": "عمق خواندن",
  "content_report.field.block_type": "نوع بلوک",
  "content_report.field.campaign": "کمپین",
  "content_report.field.clicks": "کلیک‌ها",
  "content_report.field.deletable": "حذف‌شدنی",
  "content_report.field.entries": "نوشته‌ها",
  "content_report.field.entry": "نوشته",
  "content_report.field.finished": "تا پایان خوانده",
  "content_report.field.finished_pct": "درصد تا پایان خوانده",
  "content_report.field.first_day": "نخستین روز",
  "content_report.field.last_day": "آخرین روز",
  "content_report.field.locale": "زبان",
  "content_report.field.measured": "اندازه‌گیری‌شده",
  "content_report.field.median_depth": "میانهٔ عمق خواندن",
  "content_report.field.name": "نام",
  "content_report.field.offered": "عرضه‌شده",
  "content_report.field.placements": "جای‌گذاری‌ها",
  "content_report.field.reads": "خوانده‌شدن‌ها",
  "content_report.field.short_link": "پیوند کوتاه",
  "content_report.field.slug": "نامک",
  "content_report.field.status": "وضعیت",
  "content_report.field.title": "عنوان",
  "content_report.links_short_link_campaigns.description":
    "کلیک‌ها برای هر پیوند کوتاه در هر کمپین، جمع‌شده از شمارنده‌های روزانه. دو دسته اعلام می‌شوند تا خالی نمانند: کمپین خالی یعنی پیوند بی هیچ کمپینی دنبال شده است (حالت معمول پیوندی که در پیامی هم‌رسانی شده) و «(other)» همهٔ آن چیزی است که از سقف تنوع روزانه گذشته است.\n\nاین اندازه‌گیری ذاتاً تجمیعی است. پشت این ارقام هیچ سابقه‌ای برای هر کلیک نیست و جدولی هم نیست که بتواند آن را نگه دارد، پس پرسش‌هایی دربارهٔ این‌که چه کسی، از کجا یا روی چه چیزی کلیک کرده از این گزارش پرسیده نمی‌شوند: به عمد، نه از سر غفلت.\n\nروزها از نیمه‌شب UTC‌اند، هم‌خوان با شمارنده، پس با تغییر تنظیم منطقهٔ زمانی سری جابه‌جا نمی‌شود.",
  "content_report.links_short_link_campaigns.label": "کمپین‌های پیوند کوتاه",

  // --- the filters (backlog 1474) ---
  "content_report.filter.campaign.description":
    "فقط همین کمپین. مقدار خالی یعنی کلیک‌هایی که از هیچ کمپینی نیامده‌اند.",
  "content_report.filter.campaign.label": "کمپین",
  "content_report.filter.entry.description": "فقط همین نوشته.",
  "content_report.filter.entry.label": "نوشته",
  "content_report.filter.language.description": "فقط همین زبان.",
  "content_report.filter.language.label": "زبان",
  "content_report.filter.limit.description": "بیشترین تعداد ردیفی که گزارش نشان می‌دهد.",
  "content_report.filter.limit.label": "تعداد ردیف",
  "content_report.filter.short_link.description": "فقط همین پیوند کوتاه، با کد آن.",
  "content_report.filter.short_link.label": "پیوند کوتاه",
  "content_report.filter.unused_only.description":
    "فقط نوع بلوک‌هایی که هنوز کسی به کار نبرده است و می‌توان کنارشان گذاشت.",
  "content_report.filter.unused_only.label": "فقط بلوک‌های بی‌استفاده",
};
