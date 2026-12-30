/** Persian catalog — the import / export engine (M42). */
export const faTransfer: Readonly<Record<string, string>> = {
  // --- the job itself -------------------------------------------------------
  "transfer.not_found": "چنین برون‌بری یا درون‌ریزی وجود ندارد.",
  "transfer.unknown_definition": "برون‌بر یا درون‌ریزی با این کلید وجود ندارد.",
  "transfer.status_wrong_direction": "یک کار {direction} نمی‌تواند در وضعیت {status} باشد.",

  // --- the gate: may you export this, how far, and which columns (T42.1d) --
  "transfer.export_forbidden": "شما اجازهٔ برون‌بری این داده‌ها را ندارید.",
  "transfer.import_forbidden": "شما اجازهٔ درون‌ریزی این داده‌ها را ندارید.",
  "transfer.export_scope_unsupported":
    "دسترسی شما به این داده‌ها تنها به رکوردهای خودتان محدود است و این برون‌بری را نمی‌توان این‌گونه محدود کرد.",
  "transfer.unknown_column": "این برون‌بری ستونی به نام «{column}» ندارد.",
  "transfer.no_columns": "دست‌کم یک ستون برای برون‌بری انتخاب کنید.",
  "transfer.preset_not_found": "آن مجموعه ستون ذخیره‌شده دیگر وجود ندارد.",
  "transfer.preset_no_columns": "مجموعه ستون ذخیره‌شده باید دست‌کم یک ستون داشته باشد.",
  "transfer.preset_too_many_columns": "تعداد ستون‌ها از حد مجاز یک مجموعه بیشتر است.",
  "transfer.preset_duplicate_column": "ستون «{column}» دو بار در آن مجموعه آمده است.",
  "transfer.preset_invalid_name": "برای مجموعه ستون ذخیره‌شده نامی بگذارید.",
  "transfer.preset_name_taken": "شما مجموعه ستونی با همین نام دارید.",
  "transfer.preset_and_columns":
    "یا مجموعه ستون ذخیره‌شده را انتخاب کنید یا ستون‌ها را فهرست کنید، نه هر دو.",
  "transfer.preset_wrong_exporter": "آن مجموعه ستون به برون‌بری دیگری تعلق دارد ({definition}).",
  "transfer.unknown_format": "این برون‌بری را نمی‌توان در قالب «{format}» تولید کرد.",

  // --- the personal-column gate (D42.4) -------------------------------------
  "transfer.personal_columns_refused":
    "شما اجازهٔ برون‌بری ستون‌هایی که هویت اشخاص را نشان می‌دهند ندارید. " +
    "یا این ستون‌ها را از درخواست حذف کنید، یا دسترسی جداگانهٔ آن را بگیرید.",
  "transfer.reason_required":
    "برون‌بری ستون‌های حاوی اطلاعات هویتی نیازمند ذکر دلیل است و آن دلیل ثبت می‌شود.",
  "transfer.reason_not_required": "این برون‌بری ستون هویتی ندارد، پس دلیلی نمی‌خواهد.",
  "transfer.column_forbidden":
    "شما اجازهٔ برون‌بری ستون «{column}» را ندارید. آن را از درخواست حذف کنید، " +
    "یا دسترسی لازم را بگیرید.",

  // --- filters and saved views (T42.1h) -------------------------------------
  "transfer.unknown_filter": "این برون‌بری صافی «{filter}» را نمی‌پذیرد.",
  "transfer.invalid_filter": "مقدار داده‌شده برای صافی «{filter}» معتبر نیست.",
  "transfer.missing_filter": "این برون‌بری به صافی «{filter}» نیاز دارد.",
  "transfer.filters_and_saved_view":
    "یا یک نمای ذخیره‌شده بفرستید یا مجموعه‌ای از صافی‌ها، نه هر دو — با هم ناسازگارند.",
  "transfer.saved_view_not_found": "چنین نمای ذخیره‌شده‌ای وجود ندارد.",
  "transfer.saved_view_wrong_resource":
    "آن نمای ذخیره‌شده برای صفحهٔ {view} است و این برون‌بری از {definition} است.",
  "transfer.saved_view_query_invalid": "پالایه‌های ذخیره‌شدهٔ آن نما خوانده نمی‌شود.",

  // --- the download (T42.1c) ------------------------------------------------
  "transfer.download_not_recorded":
    "این فایل داده شخصی دارد و دریافت آن ثبت نشد، بنابراین فرستاده نشد. کمی بعد دوباره تلاش کنید.",
  "transfer.download_refused": "این پیوند دریافت معتبر نیست.",
  "transfer.inline_export_failed":
    "خروجی‌گیری ناموفق بود و فایلی ساخته نشد. برای دیدن علت، خروجی {jobId} را باز کنید.",
  "transfer.inline_export_cancelled":
    "خروجی‌گیری پیش از پایان لغو شد و فایلی ساخته نشد (خروجی {jobId}).",
  "transfer.download_expired":
    "این پرونده منقضی شده و حذف شده است. برای گرفتن نسخهٔ تازه، برون‌بری را دوباره اجرا کنید.",

  // --- failures a requester reads (T42.1e) ----------------------------------
  "transfer.failed_unknown":
    "برون‌بری ناموفق بود. دوباره تلاش کنید و اگر تکرار شد به مدیر اطلاع دهید.",
  "transfer.failed_stalled":
    "اجرا پیش از پایان متوقف شد، احتمالاً به‌دلیل راه‌اندازی دوبارهٔ کارگر. دوباره آغاز کنید.",

  // --- reading the file (T42.2a, T42.2f) ------------------------------------
  "transfer.import.file.jsonl_line_invalid": "سطر {detail} این پرونده JSON معتبر نیست.",
  "transfer.import.file.jsonl_line_not_object":
    "سطر {detail} این پرونده یک شیء JSON نیست. هر سطر باید یک ردیف باشد.",
  "transfer.import.file.empty": "این پرونده هیچ سطری ندارد.",
  "transfer.import.cancelled": "درون‌ریزی متوقف شد. چیزی نوشته نشد.",
  "transfer.import.params_malformed":
    "پارامترهای درون‌ریزی باید یک شیء JSON باشند که مقادیر مورد نیاز این درون‌ریز را نام ببرد. " +
    "فهرست آن‌ها در کاتالوگ آمده است.",
  "transfer.import.file.duplicate_column":
    "دو ستون این پرونده هر دو به «{detail}» نگاشت می‌شوند. یکی را حذف کنید؛ نمی‌توانیم تشخیص دهیم کدام را می‌خواستید.",
  "transfer.import.file.missing_columns":
    "ستون‌های موردنیاز این درون‌بری در پرونده نیست: {detail}.",
  "transfer.import.file.missing_match_columns":
    "ستون‌هایی که هر رکورد را مشخص می‌کنند در پرونده نیست: {detail}. بدون آن‌ها هر سطر به‌جای به‌روزرسانی، رکورد تازه‌ای می‌سازد.",
  "transfer.import.file.missing_any_match_column":
    "هیچ‌یک از ستون‌هایی که می‌توانند رکورد را مشخص کنند در پرونده نیست: {detail}. دست‌کم یکی از آن‌ها لازم است، وگرنه هر سطر به‌جای به‌روزرسانی، رکورد تازه‌ای می‌سازد.",

  "transfer.import.file.purged":
    "پروندهٔ بارگذاری‌شدهٔ این درون‌ریزی حذف شده است. پرونده‌ها مدتی پس از پایان کار نگه داشته می‌شوند؛ برای اجرای دوباره آن را دوباره بارگذاری کنید.",
  "transfer.import.expected_multipart":
    "صفحه‌گسترده را به‌صورت بارگذاری چندبخشی در فیلد «file» بفرستید.",
  "transfer.import.file.unsupported_format": "این پرونده CSV، XLSX یا JSONL نیست.",
  "transfer.import.csv.encoding_not_utf8":
    "این پرونده UTF-8 معتبر نیست و بدون حدس‌زدن خواندنی نیست. آن را با قالب «CSV UTF-8» ذخیره و دوباره بارگذاری کنید.",
  "transfer.import.csv.unterminated_quote":
    "یکی از مقدارهای داخل گیومه در این پرونده بسته نشده است و ادامهٔ پرونده خواندنی نیست.",
  "transfer.import.csv.cell_too_large": "مقدار سطر {detail} برای درون‌بری بزرگ‌تر از حد مجاز است.",
  "transfer.import.csv.too_many_rows": "این پرونده بیش از {detail} سطر دارد.",

  "transfer.import.zip.not_an_archive": "این پرونده صفحه‌گستردهٔ معتبری نیست.",
  "transfer.import.zip.truncated": "این پرونده ناقص است؛ ممکن است بارگذاری آن کامل نشده باشد.",
  "transfer.import.zip.encrypted":
    "این صفحه‌گسترده رمز دارد. رمز را بردارید و دوباره بارگذاری کنید.",
  "transfer.import.zip.zip64_unsupported":
    "این صفحه‌گسترده بزرگ‌تر از چیزی است که این درون‌بری پشتیبانی می‌کند.",
  "transfer.import.zip.too_many_entries": "این پرونده بخش‌های بیش از حد دارد ({detail}).",
  "transfer.import.zip.entry_too_large":
    "بخشی از این پرونده ({detail}) برای بازکردن بزرگ‌تر از حد مجاز است.",
  "transfer.import.zip.total_too_large": "این پرونده بیش از حد مجاز باز می‌شود.",
  "transfer.import.zip.ratio_exceeded":
    "این پرونده {detail} باز می‌شود؛ بسیار فراتر از هر صفحه‌گستردهٔ واقعی، و بدون بازشدن رد شد.",
  "transfer.import.zip.unsupported_method":
    "بخشی از این پرونده از فشرده‌سازی‌ای استفاده می‌کند که خواندنی نیست.",
  "transfer.import.zip.corrupt_entry": "بخشی از این پرونده ({detail}) آسیب دیده است.",
  "transfer.import.zip.missing_entry": "بخش موردنیاز ({detail}) در این صفحه‌گسترده نیست.",

  "transfer.import.xlsx.not_a_workbook": "این پرونده کارپوشهٔ صفحه‌گسترده نیست.",
  "transfer.import.xlsx.no_worksheet": "این کارپوشه هیچ برگه‌ای ندارد.",
  "transfer.import.xlsx.date_system_1904":
    "این کارپوشه از تقویم ۱۹۰۴ استفاده می‌کند و همهٔ تاریخ‌های آن چهار سال خطا خواهد داشت. آن را با یک برنامهٔ صفحه‌گستردهٔ امروزی دوباره ذخیره کنید.",
  "transfer.import.xlsx.cell_too_large":
    "مقداری در سطر {detail} برای درون‌ریزی بیش از حد بزرگ است.",
  "transfer.import.xlsx.too_many_rows": "این کارپوشه بیش از {detail} سطر دارد.",
  "transfer.import.xlsx.phantom_leap_day":
    "یکی از تاریخ‌های این پرونده ۲۹ فوریهٔ ۱۹۰۰ است که هرگز وجود نداشته.",

  // --- one cell (T42.2a AC3) ------------------------------------------------
  "transfer.import.cell.not_an_integer": "«{value}» عدد صحیح نیست.",
  "transfer.import.cell.number_too_large": "«{value}» بزرگ‌تر از آن است که دقیق ذخیره شود.",
  "transfer.import.cell.not_a_number":
    "«{value}» عدد نیست. عدد را ساده و بدون جداکننده بنویسید، مانند 1234.56.",
  "transfer.import.cell.not_a_boolean": "«{value}» مقدار بله/خیر نیست.",
  "transfer.import.cell.not_a_date": "«{value}» تاریخ نیست. از قالب 2026-03-14 استفاده کنید.",
  "transfer.import.cell.number_in_date_column":
    "«{value}» عددی ساده در ستون تاریخ است. قالب سلول را تاریخ کنید یا تاریخ را به شکل 2026-03-14 بنویسید.",
  "transfer.import.cell.unknown_date_format":
    "معنای «{value}» روشن نیست: قالب عددی سلول آن را نمی‌شناسیم. قالب سلول را تاریخ کنید یا تاریخ را به شکل 2026-03-14 بنویسید.",
  "transfer.import.cell.formula_error":
    "این سلول خطای صفحه‌گسترده دارد ({value}). فرمول را اصلاح کنید یا مقدار درست را جای‌گذاری کنید.",
  "transfer.import.cell.unsupported_type": "این ستون درون‌بری‌پذیر نیست.",

  // --- the preview (T42.2b) -------------------------------------------------
  "transfer.import.preview.not_previewed":
    "این درون‌بری پیش‌نمایش نشده است، یا پیش‌نمایش آن پیش‌تر استفاده شده.",
  "transfer.import.preview.not_previewable":
    "این درون‌بری در حال اجراست یا رکوردهایی نوشته است، پس دیگر نمی‌توان آن را پیش‌نمایش کرد. برای درون‌بری تازه، پرونده را دوباره بارگذاری کنید.",
  "transfer.import.preview.expired":
    "این پیش‌نمایش منقضی شده است. ممکن است داده‌ها از آن زمان تغییر کرده باشند؛ پیش از اعمال، پرونده را دوباره پیش‌نمایش کنید.",
  "transfer.import.preview.token_mismatch": "این تأیید برای این درون‌بری معتبر نیست.",
  "transfer.preview.effect.context.default": "قیمت پیش‌فرض",
  "transfer.preview.effect.context.price_list": "فهرست قیمت",

  // --- delivery destinations (M57 T57.10) ------------------------------------
  "transfer.destination.not_found": "چنین مقصد تحویلی وجود ندارد.",
  "transfer.destination.endpoint_invalid": "«{endpoint}» نشانی معتبری نیست.",
  "transfer.destination.endpoint_not_tls":
    "نشانی تحویل باید https باشد. پرونده‌ها بدون نظارت از این سامانه بیرون می‌روند و راهی برای خاموش‌کردن این شرط نیست.",
  "transfer.destination.endpoint_private":
    "«{endpoint}» به شبکهٔ خصوصی اشاره می‌کند. برون‌بری زمان‌بندی‌شده تنها به میزبانی با نشانی عمومی تحویل می‌دهد.",
  "transfer.destination.endpoint_unresolvable":
    "«{endpoint}» به هیچ نشانی‌ای ترجمه نمی‌شود؛ چیزی به آن تحویل داده نخواهد شد.",
  "transfer.destination.credential_half":
    "هر دو نیمهٔ کلید را با هم تغییر دهید یا هیچ‌کدام را — شناسهٔ تازه با کلید مخفی قدیمی در نخستین تحویل شکست می‌خورد.",
  "transfer.destination.in_use":
    "{count} زمان‌بندی هنوز به اینجا تحویل می‌دهند. پیش از حذف این مقصد، آن‌ها را به مقصد دیگری ببرید یا حذف کنید. آن‌هایی را که شما نمی‌بینید، کسی می‌تواند تغییر دهد که اجازهٔ همان برون‌بری را دارد.",
  "transfer.destination.duplicate_label": "مقصد دیگری در این سازمان پیش‌تر «{label}» نام دارد.",

  // --- scheduled exports (M57 T57.10) ----------------------------------------
  "transfer.schedule.reason.switched_off": "یک اپراتور آن را خاموش کرد.",
  "transfer.schedule.reason.creator_lost_personal_right":
    "کسی که آن را ساخته دیگر اجازهٔ خروجی گرفتن از ستون‌های شخصی را ندارد.",
  "transfer.schedule.reason.creator_lost_right":
    "کسی که آن را ساخته دیگر مجوز {permission} را ندارد.",
  "transfer.schedule.reason.deleted": "زمان‌بندی پیش از ارسال فایل حذف شد.",
  "transfer.schedule.reason.was_off": "زمان‌بندی خاموش بود.",
  "transfer.schedule.reason.feature_off": "خروجی‌های زمان‌بندی‌شده روی این سامانه خاموش است.",
  "transfer.schedule.reason.exporter_missing":
    "خروجی {exporter} در دسترس نیست: ماژول آن خاموش است یا حذف شده است.",
  "transfer.schedule.reason.report_missing": "گزارش {report} دیگر در دسترس نیست.",
  "transfer.schedule.reason.other": "{detail}",
  "transfer.schedule.not_found": "چنین زمان‌بندی برون‌بری وجود ندارد.",
  "transfer.schedule.feature_off":
    "برون‌بری زمان‌بندی‌شده در این سامانه خاموش است. مدیر می‌تواند آن را از بخش قابلیت‌ها روشن کند.",
  "transfer.schedule.creator_lacks_right":
    "این زمان‌بندی به نام سازنده‌اش اجرا می‌شود و او دیگر اینجا {permission} را ندارد. کسی که این اجازه را دارد باید زمان‌بندی تازه‌ای بسازد.",
  "transfer.schedule.duplicate":
    "زمان‌بندی یکسانی از پیش وجود دارد: «{schedule}». دو تای آن یک پرونده را دو بار تحویل می‌دهد.",

  // --- one row, at apply (T42.2c) -------------------------------------------
  "transfer.import.row.out_of_scope":
    "«{value}» به چیزی تعلق دارد که به آن دسترسی ندارید. تغییری نکرد و رکورد تازه‌ای هم برایش ساخته نشد.",
  "transfer.import.row.write_failed": "سطر {value} ذخیره نشد.",
  "transfer.import.row.service_failed": "سطر {value} پردازش نشد.",
  "transfer.import.apply.too_large_for_all_or_nothing":
    "حالت همه‌یا‌هیچ حداکثر {detail} سطر را یک‌جا اعمال می‌کند، چون کل پرونده را در یک تراکنش پایگاه‌داده نگه می‌دارد. پرونده را تقسیم کنید، یا در حالت بیشینهٔ‌ممکن اعمال کنید و سطرهای ناموفق را اصلاح کنید.",

  // --- the failure report (T42.2d) ------------------------------------------
  "transfer.import.report.none": "این درون‌بری سطر ناموفقی برای گزارش ندارد.",
  "transfer.import.report.reason_column": "علت وارد نشدن این سطر",
  "transfer.import.report.row_reason": "{column}: {message}",
  "transfer.import.report.truncated":
    "تنها {detail} سطر نخستِ ناموفق فهرست شده است. همین‌ها را اصلاح و دوباره بارگذاری کنید تا گزارش بعدی بقیه را نشان دهد.",

  // --- the price importer (T42.3d) ------------------------------------------
  "transfer.import.price.unknown_currency":
    "«{value}» ارزی نیست که این فروشگاه داشته باشد. کد را دقیقاً همان‌طور که برون‌بری نوشته بنویسید.",
  "transfer.import.price.negative_amount": "قیمت نمی‌تواند کمتر از هیچ باشد ({value}).",
  "transfer.import.price.not_minor_units":
    "«{value}» عدد صحیحی از کوچک‌ترین واحد این ارز نیست. قیمت‌ها عدد صحیح‌اند — برای ۱۲٫۵۰ در ارزی با دو رقم اعشار بنویسید ۱۲۵۰ و در ارزی بدون اعشار بنویسید ۱۲۵۰.",
  "transfer.import.price.compare_at_below_amount":
    "قیمت «پیش‌از» {value} از قیمتی که روی آن خط خورده کمتر است؛ این یعنی تخفیف منفی.",
  "transfer.import.price.ambiguous_reference":
    "شناسهٔ «{value}» به بیش از یک مطلب اشاره می‌کند. ستون‌های نوع محتوا و زبان را برای این سطر پر کنید.",
  "transfer.import.price.unknown_reference": "محصولی با شناسهٔ «{value}» وجود ندارد.",
  "transfer.import.price.unknown_unit": "واحد محصولی با کد «{value}» وجود ندارد.",
  "transfer.import.unit.unknown_reference": "محصولی با مرجع «{value}» وجود ندارد.",
  "transfer.import.unit.code_required":
    "هر گونه به کد نیاز دارد: کد همان چیزی است که در فایل نامش می‌برد.",
  "transfer.import.unit.options_unreadable":
    "«{value}» ترکیبی از گزینه‌ها نیست. آن را به شکل «size=m; colour=black» بنویسید.",
  "transfer.import.unit.options_refused":
    "«{value}» ترکیبی نیست که این محصول با آن فروخته شود: هر گزینه و مقدار باید از آنچه نوع محصول عرضه می‌کند باشد و همهٔ گونه‌های یک محصول همان گزینه‌ها را مشخص می‌کنند.",
  "transfer.import.unit.options_changed":
    "گونه‌ای که این کد را دارد ترکیب دیگری است و فایل ترکیب یک گونه را عوض نمی‌کند («{value}»). همان گونه را ویرایش کنید، یا کنارش بگذارید و گونهٔ دیگری اضافه کنید.",
  "transfer.import.unit.duplicate_combination":
    "این محصول از پیش گونه‌ای با همین ترکیب دارد: «{value}».",
  "transfer.import.unit.code_taken": "واحد محصول دیگری کد «{value}» را دارد.",
  "transfer.import.unit.retired_row":
    "«{value}» کنارگذاشته علامت خورده است و این محصول گونهٔ کنارگذاشته‌ای با این کد ندارد. فایل گونه‌ای را کنار نمی‌گذارد: برای افزودن، علامت را بردارید، یا آن را در پنل کنار بگذارید.",
  "transfer.import.unit.position_invalid": "«{value}» جایگاه نیست: عدد صحیحی از ۰ به بالا بنویسید.",
  "transfer.import.price.unknown_price_list": "فهرست قیمتی با کلید «{value}» وجود ندارد.",
  "transfer.import.price.price_list_currency": "فهرست قیمت «{value}» ارز دیگری دارد.",
  // --- the customer importer (M57 T57.1) ------------------------------------
  "transfer.import.customer.invalid_email":
    "“{value}” یک نشانی ایمیل نیست. این ستون، حساب را مشخص می‌کند؛ سطری بدون آن نه پیدا می‌شود و نه ساخته می‌شود.",
  "transfer.import.customer.unknown_status":
    "“{value}” یک وضعیت معتبر نیست. دقیقاً همان‌گونه که خروجی نوشته، ACTIVE یا DISABLED را به‌کار ببرید.",
  "transfer.import.customer.locale_not_enabled":
    "“{value}” زبانی نیست که این سامانه فعال کرده باشد؛ هیچ چیزی هرگز به آن نمایش داده نمی‌شود.",
  "transfer.import.redirect.self_loop": "یک تغییر مسیر نمی‌تواند به مسیر مبدأ خودش اشاره کند.",
  "transfer.import.redirect.would_loop":
    "این مقصد یک حلقهٔ تغییر مسیر می‌بندد و بازدیدکننده هرگز به جایی نمی‌رسد.",
  "transfer.import.redirect.manual_conflict":
    "کسی این تغییر مسیر را دستی تنظیم کرده و به جای دیگری اشاره می‌کند. آن را در پنل تغییر دهید " +
    "یا این سطر را حذف کنید.",
  "transfer.import.redirect.match_kind_unknown":
    "هر تغییرمسیر یا یک مسیر دقیق را تطبیق می‌دهد یا یک الگو. «exact» یا «pattern» بنویسید، " +
    "یا ستون را برای قاعدهٔ دقیق خالی بگذارید.",
  "transfer.import.entry.unknown_type":
    "این سامانه هیچ نوع محتوایی با این کلید ندارد. درون‌ریزی هرگز نوع محتوا نمی‌سازد.",
  "transfer.import.entry.unknown_status": "وضعیت یک محتوا باید DRAFT، PUBLISHED یا ARCHIVED باشد.",
  "transfer.import.entry.unknown_term":
    "هیچ اصطلاحی با این نامک در دسته‌بندی این فیلد نیست. درون‌ریزی هرگز اصطلاح نمی‌سازد.",
  "transfer.import.entry.unknown_reference":
    "هیچ محتوایی که شما ببینید این نامک را ندارد، پس این ارجاع ذخیره نمی‌شود.",
  "transfer.import.customer.profile_not_unique":
    "مشتری دیگری همین پاسخ را دارد و این فیلد باید یکتا باشد.",
  "transfer.import.customer.phone_taken":
    "“{value}” هم‌اکنون شماره تلفن مشتری دیگری است. هر شماره فقط یک حساب را مشخص می‌کند.",
  "transfer.import.customer.address_kept":
    "نشانی این ردیف با نشانی خود مشتری فرق دارد و ورود فایل آن را بازنویسی نمی‌کند. نشانی خود مشتری نگه داشته شد.",
  "transfer.import.customer.phone_required":
    "این ردیف یک حساب تازه می‌سازد و حساب در این سامانه به شمارهٔ تلفن نیاز دارد.",
  "transfer.import.customer.invalid_phone":
    "“{value}” یک شمارهٔ تلفن کامل نیست. آن را با کد کشور بنویسید، همان‌گونه که خروجی می‌نویسد (+14155550132)؛ شماره‌ای بدون کد کشور فقط جایی خوانده می‌شود که این سامانه کد کشور پیش‌فرض داشته باشد.",
  "transfer.import.customer.identifier_missing":
    "این ردیف نه نشانی ایمیل دارد و نه شمارهٔ تلفن، پس حسابی نیست که منظورش باشد.",
  "transfer.import.customer.email_required":
    "این ردیف یک حساب تازه می‌سازد و حساب در این سامانه به نشانی ایمیل نیاز دارد.",
  // --- the stock-movement importer (#758) ----------------------------------
  "transfer.import.file.column_forbidden":
    "این پرونده ستون «{detail}» را دارد که شما اجازهٔ نوشتن آن را ندارید. " +
    "ستون را حذف کنید، یا دسترسی لازم را بگیرید.",
  "transfer.import.stock_movement.id_malformed":
    "«{value}» شناسهٔ یک جابه‌جایی نیست. برای جابه‌جایی تازه خانه را خالی بگذارید، یا شناسه را دقیقاً همان‌گونه که خروجی نوشته نگه دارید.",
  "transfer.import.stock_movement.occurred_at_invalid":
    "«{value}» یک لحظهٔ زمانی نیست. آن را مانند خروجی بنویسید — 2026-03-20T21:30:00.000Z — یا برای «همین حالا» خالی بگذارید.",
  "transfer.import.stock_movement.quantity_required":
    "هر جابه‌جایی مقدار می‌خواهد: مثبت برای موجودی ورودی و منفی برای موجودی خروجی.",
  "transfer.import.stock_movement.unit_required":
    "هر جابه‌جایی کد واحدی را که جابه‌جا می‌شود می‌خواهد.",
  "transfer.import.stock_movement.unknown_unit": "واحد محصولی با کد «{value}» وجود ندارد.",
  "transfer.import.stock_movement.ambiguous_unit":
    "بیش از یک واحد محصول کد «{value}» را دارد، پس سطر نمی‌تواند بگوید کدام جابه‌جا شده است. ابتدا کدهای متمایز بدهید.",
  "transfer.import.stock_movement.unknown_location": "انباری با کلید «{value}» وجود ندارد.",
  "transfer.import.stock_movement.cost_amount_missing":
    "این سطر ارز یا نرخ هزینه دارد اما مبلغ هزینه ندارد. مبلغ را بنویسید یا آن دو را هم خالی کنید — هزینهٔ خالی یعنی جابه‌جایی بدون بهای تمام‌شده ثبت می‌شود، نه رایگان.",
  "transfer.import.stock_movement.rate_invalid":
    "«{value}» نرخ نیست. یک عدد اعشاری مثبت با نقطه بنویسید، مانند 0.92.",
  "transfer.import.stock_movement.recorded":
    "این جابه‌جایی پیش‌تر ثبت شده و جابه‌جایی ثبت‌شده تغییرپذیر نیست. ستون را به همان مقدار خروجی برگردانید و به‌جای آن یک جابه‌جایی اصلاحی ثبت کنید.",
  // A serial row moves its piece through the piece's lifecycle (#1128).
  "transfer.import.stock_movement.serial_no_transition":
    "اصلاحیه فقط شمارش را تغییر می‌دهد و خود کالا را جابه‌جا نمی‌کند، پس نمی‌تواند شمارهٔ سریال داشته باشد. آن را در این فروشگاه با انبارگردانی یا اصلاح بهای تمام‌شده ثبت کنید.",
  "transfer.import.stock_movement.serial_quantity":
    "ردیفی که شمارهٔ سریال دارد دقیقاً یک قطعه را جابه‌جا می‌کند: ۱ برای ورود و منفی ۱ برای خروج.",
  "transfer.import.stock_movement.serial_unknown":
    "این واحد قطعه‌ای با این شمارهٔ سریال ندارد. اول ردیفی را وارد کنید که آن را تحویل گرفته است.",

  // --- the content-entry export (M57 T57.3) ---------------------------------
  "transfer.export.entries.type_required":
    "ابتدا یک نوع محتوا انتخاب کنید. ستون‌های هر مدخل، ستون‌های نوع آن است؛ پرونده‌ای شامل همه نوع‌ها بیشتر خالی می‌ماند.",
  "transfer.export.entries.unknown_type": "نوع محتوایی با کلید “{typeKey}” وجود ندارد.",
};
