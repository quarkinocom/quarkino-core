/**
 * Persian catalog — document numbering, legal documents, credit notes and the
 * returns/claims workflow (M40). Mirrors `en/invoicing.ts` key for key; the
 * parity test fails on any key present in one locale and missing from the other.
 */
export const faInvoicing: Readonly<Record<string, string>> = {
  // --- document numbering (T40.4a / T40.4b) ---------------------------------
  "numbering.series_not_found": "چنین سری شماره‌گذاری اسنادی وجود ندارد.",
  "numbering.void_reason_required":
    "ابطال شمارهٔ سند به دلیل نیاز دارد — گزارش ممیزی آن را نمایش می‌دهد و ابطال بدون دلیل چیزی را توضیح نمی‌دهد.",
  "numbering.series_period_mismatch":
    "این سری هم‌اکنون دورهٔ دیگری را می‌شمارد، بنابراین شمارندهٔ آن به این دوره منتقل نمی‌شود.",

  "numbering.period_closed":
    "سری «{series}» از دورهٔ {period} گذشته است. شماره‌ای در دورهٔ بسته درج نمی‌شود — سند تاریخی همان شماره‌ای را نگاه می‌دارد که با آن صادر شده است.",

  // --- fiscal documents (T40.2a / T40.2c) -----------------------------------
  "invoice.document_not_found": "چنین سندی وجود ندارد.",
  "invoice.snapshot_insufficient":
    "این سفارش نمی‌تواند فاکتور معتبری تولید کند — {fields} ندارد. هیچ سندی صادر نشد.",
  "invoice.credit_reference_required":
    "اعلامیهٔ بستانکار به شناسهٔ بازپرداختی که همراه آن است نیاز دارد تا اجرای دوباره یک اعلامیه صادر کند، نه دو تا.",
  "invoice.nothing_left_to_credit":
    "این فاکتور پیش‌تر به‌طور کامل بستانکار شده است. چیز دیگری بازگردانده نمی‌شود.",
  "invoice.credit_exceeds_invoice":
    "این مبلغ بیش از مبلغ صدور فاکتور است. حداکثر {remaining} برای بازگرداندن باقی مانده است.",

  // --- returns and claims (T40.1) --------------------------------------------
  "claim.not_found": "چنین مرجوعی وجود ندارد.",
  "claim.reason_not_found": "این دلیل مرجوعی در دسترس نیست.",
  "claim.reason_key_invalid": "کلید فقط حروف کوچک انگلیسی، رقم و زیرخط است و با حرف شروع می‌شود.",
  "claim.reason_key_taken": "دلیل مرجوعی دیگری با این کلید وجود دارد.",
  "claim.reasons_are_the_instances":
    "دلایل مرجوعی متعلق به کل سامانه است. برای تغییر، در سازمان اصلی کار کنید.",
  "claim.reason_system": "این دلیل همراه سیستم آمده است. به‌جای حذف، غیرفعالش کنید.",
  "claim.reason_in_use": "برای این دلیل مرجوعی ثبت شده است. به‌جای حذف، غیرفعالش کنید.",
  "claim.item_not_found": "این قلم در این مرجوعی نیست.",
  "claim.line_not_on_order": "این قلم در این سفارش نیست.",
  "claim.no_items": "مرجوعی دست‌کم به یک قلم نیاز دارد.",
  "claim.quantity_positive": "تعداد مرجوعی باید عددی صحیح و بزرگ‌تر از صفر باشد.",
  "claim.quantity_exceeds_ordered": "بیش از تعداد سفارش‌داده‌شده نمی‌توانید مرجوع کنید.",
  "claim.item_already_claimed": "«{item}» هم‌اکنون در مرجوعی بازِ دیگری از این سفارش است.",
  "claim.quantity_exceeds_unclaimed":
    "از «{item}» تنها {remaining} عدد را هنوز می‌توان مرجوع کرد؛ باقی آن پیش‌تر در درخواست مرجوعی است.",
  "claim.order_not_paid": "این سفارش هنوز پرداخت نشده است، پس فعلاً چیزی برای درخواست روی آن نیست.",
  "claim.item_already_decided":
    "«{item}» پیش‌تر با نتیجهٔ {outcome} تعیین تکلیف شده است. تصمیم دوباره، انبار یا بازپرداخت را دو بار انجام می‌دهد.",
  "claim.item_undecided":
    "پیش از نهایی‌شدن مرجوعی هر قلم باید نتیجه داشته باشد — {item} هنوز ندارد.",
  "claim.evidence_required": "این دلیل پیش از ثبت مرجوعی به عکس یا مدرک نیاز دارد.",
  "claim.evidence_not_usable":
    "ابتدا عکس‌ها را روی همین سفارش بارگذاری کنید و سپس مرجوعی را ثبت کنید — هر فایل یک بار قابل استفاده است.",
  "claim.rejection_reason_required":
    "رد کردن یک قلم به دلیل نیاز دارد — متن آن به مشتری گفته می‌شود.",
  "claim.not_delivered": "مرجوعی با دلیل «{reason}» تنها پس از تحویل سفارش ثبت می‌شود.",
  "claim.window_closed": "مهلت {days} روزهٔ مرجوعی «{reason}» برای این سفارش گذشته است.",
  "claim.not_eligible": "این سفارش با آن دلیل مرجوع نمی‌شود.",
  "claim.decisions_closed": "این مرجوعی در وضعیت {state} است و اقلام آن دیگر تعیین تکلیف نمی‌شوند.",
  "claim.move_rejection_reason_required":
    "دلیل رد مرجوعی را بنویسید: یادداشتی اضافه کنید یا برای کالا دلیل ثبت کنید.",
  "withdrawal.note_condition":
    "کالا را استفاده‌نشده و در همان وضعیتی که دریافت کرده‌اید بازگردانید.",
  "withdrawal.note_packaging":
    "برای دریافت کامل وجه، کالا را در بسته‌بندی اصلی و با برچسب‌ها یا مهرهای سالم پس بفرستید.",
  "withdrawal.note_rights": "این مرجوعی به حقوق قانونی شما به‌عنوان خریدار آسیبی نمی‌زند.",
  "claim.cancel_must_confirm": "انصراف از مرجوعی باید صریحاً تأیید شود.",
  "claim.capability_required": "شما اجازهٔ کار با صف مرجوعی‌ها را ندارید.",
  "claim.transition_not_yours": "این گام را مشتری روی مرجوعی انجام نمی‌دهد.",
  "claim.transition_not_manual": "این گام خودکار اجرا می‌شود و دستی فراخوانده نمی‌شود.",
  "claim.transition_capability_required": "شما اجازهٔ انجام این گام را ندارید.",
  "claim.transition_refused": "این گام پذیرفته نشد.",
  "claim.state_moved":
    "کس دیگری همین حالا وضعیت این مرجوعی را عوض کرد. صفحه را تازه کنید و دوباره تلاش کنید.",
  "claim.invalid_transition": "مرجوعی از {from} به {to} نمی‌رود. از اینجا در دسترس: {allowed}.",
  "claim.state_retired": "این مرجوعی در وضعیت «{state}» است که دیگر در فرایند وجود ندارد.",
  "claim.state_not_found": "وضعیت مرجوعی «{key}» وجود ندارد.",
  "claim.no_initial_state": "فرایند مرجوعی وضعیت آغازین ندارد.",
  "claim.effect_not_registered":
    "فرایند مرجوعی روی {transition} نام «{effect}» را برده و چیزی با آن ثبت نشده است.",

  // --- the seeded return vocabulary, so an owner's screen can translate it ---
  "claim.state.raised": "ثبت‌شده",
  "claim.state.received": "کالا دریافت شد",
  "claim.state.inspected": "بازرسی‌شده",
  "claim.state.finalised": "نهایی‌شده",
  "claim.state.rejected": "رد شده",
  "claim.state.cancelled": "لغو شده",
  "claim.reason.withdrawal": "حق انصراف",
  "claim.reason.damaged": "آسیب‌دیده رسیده",
  "claim.reason.not_as_described": "مطابق توضیحات نیست",
  "claim.reason.authenticity": "تردید در اصالت",
  "claim.reason.wrong_item": "کالای اشتباه ارسال شده",

  // --- صفحهٔ فاکتور (T62.5، #316) ---
  "invoice.pdf.title_invoice": "فاکتور",
  "invoice.pdf.title_credit_note": "اعلامیهٔ بستانکار",
  "invoice.pdf.issued": "تاریخ صدور",
  "invoice.pdf.supplied": "تاریخ عرضه",
  "invoice.pdf.due": "سررسید",
  "invoice.pdf.seller": "فروشنده",
  "invoice.pdf.buyer": "خریدار",
  "invoice.pdf.vat_number": "شمارهٔ مالیاتی {value}",
  "invoice.pdf.registration_number": "شمارهٔ ثبت {value}",
  "invoice.pdf.col_item": "شرح",
  "invoice.pdf.col_quantity": "تعداد",
  "invoice.pdf.col_unit_price": "قیمت واحد",
  "invoice.pdf.col_total": "جمع",
  "invoice.pdf.subtotal": "جمع جزء",
  "invoice.pdf.discount": "تخفیف",
  "invoice.pdf.shipping": "هزینهٔ ارسال",
  "invoice.pdf.tax": "مالیات",
  "invoice.pdf.grand_total": "مبلغ قابل پرداخت",
  "invoice.pdf.grand_total_credit": "جمع بستانکاری",
  "invoice.pdf.amends": "اصلاحیهٔ فاکتور {number}",
  "invoice.pdf.reason": "علت: {reason}",
  "invoice.pdf.payment_reference": "شناسهٔ پرداخت {value}",
  "invoice.pdf.page_of": "صفحهٔ {page} از {total}",
  "invoice.pdf.content_hash": "کد صحت {hash}",
};
