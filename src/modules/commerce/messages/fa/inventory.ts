/**
 * Persian catalog — inventory depth, units, the movement ledger and the
 * waitlist (M38). Mirrors `en/inventory.ts` key for key; the parity test fails
 * on any key present in one locale and missing from the other.
 */
export const faInventory: Readonly<Record<string, string>> = {
  // --- units of measure (T38.1a) --------------------------------------------
  "inventory.unit_concept_mismatch":
    "«{from}» واحد {fromConcept} و «{to}» واحد {toConcept} است — این دو به یکدیگر تبدیل نمی‌شوند.",
  "inventory.unit_conversion_inexact":
    "این مقدار از «{from}» با عددی صحیح از «{to}» دقیقاً بیان نمی‌شود. آن را در واحدی ثبت کنید که بتواند.",
  "inventory.quantity_not_integer": "مقدار بر حسب «{unit}» باید عددی صحیح از واحد آن باشد.",
  "inventory.quantity_not_whole": "مقدار باید عددی صحیح باشد.",
  "inventory.quantity_not_a_number": "«{amount}» مقداری نیست که با «{unit}» شمرده شود.",
  "inventory.quantity_too_precise":
    "«{unit}» تا {decimals} رقم اعشار شمرده می‌شود؛ «{amount}» دقیق‌تر از آن است.",
  "inventory.quantity_out_of_range": "تبدیل «{from}» به «{to}» از حد مجاز مقدار فراتر می‌رود.",
  "inventory.stop_sell_above_low_stock":
    "آستانه‌ی توقف فروش نمی‌تواند از آستانه‌ی هشدار موجودی کم بیشتر باشد: فروش پیش از هر هشداری متوقف می‌شد.",
  "inventory.unit_not_found": "چنین محصول یا واحد فروشی وجود ندارد.",
  "inventory.waitlist_email_required":
    "برای خبردار شدن از موجود شدن، یک نشانی ایمیل وارد کنید یا با حسابی که شمارهٔ تلفن دارد وارد شوید.",

  // --- variant options and per-quantity pricing (T38.1c) ---------------------
  "inventory.option_not_declared":
    "«{field}» از گزینه‌هایی نیست که واحدهای این کالا بر اساس آن تفاوت دارند.",

  // --- a product's variants (M79 T79.3) ---------------------------------------
  "inventory.variant_required":
    "این محصول با گونه‌هایش فروخته می‌شود: یکی از گونه‌ها را انتخاب کنید یا گونه‌ای بسازید.",
  "inventory.variant_needs_option":
    "هر گونه دست‌کم یکی از گزینه‌هایی را که نوع محصول عرضه می‌کند مشخص می‌کند.",
  "inventory.variant_axis_fixed":
    "گونه‌های این محصول بر اساس این گزینه تفاوت ندارند. نخستین گونه مشخص کرده است که محصول کدام گزینه‌ها را به کار می‌برد.",
  "inventory.variant_too_many_axes": "هر محصول حداکثر بر اساس {max} گزینه تفاوت می‌کند.",
  "inventory.variant_limit": "هر محصول هم‌زمان حداکثر {max} گونهٔ در حال فروش دارد.",
  "inventory.variant_exists": "این محصول از پیش گونه‌ای با همین مقادیر دارد.",
  "inventory.code_taken": "واحد فروش دیگری همین کد را دارد.",
  "inventory.unit_retired": "این گونه کنار گذاشته شده است و دیگر تغییر نمی‌کند.",
  "inventory.unit_not_a_variant": "این واحد خودِ کالاست، نه گونه‌ای از آن. نخست یک گونه بسازید.",
  "inventory.variant_in_use":
    "سبد یا سفارشی به این گونه اشاره دارد، پس مقادیر آن دیگر تغییر نمی‌کند. آن را کنار بگذارید و گونهٔ دیگری بسازید.",
  "inventory.option_image_invalid": "«{assetId}» تصویر عمومی کتابخانهٔ رسانهٔ این سازمان نیست.",
  "inventory.sale_window_inverted": "آخرین روز فروش نمی‌تواند پیش از نخستین روز باشد.",

  // --- the movement ledger and its vocabulary (T38.3a, T38.3b) --------------
  "inventory.movement_kind_unknown": "این نوعی از جابه‌جایی موجودی نیست که این فروشگاه ثبت کند.",
  "inventory.movement_sign_mismatch":
    "جابه‌جایی از این نوع نمی‌تواند موجودی را در آن جهت تغییر دهد.",
  "inventory.reason_not_declared": "این دلیل از دلایل تعریف‌شدهٔ این فروشگاه نیست.",
  "inventory.reason_kind_mismatch": "این دلیل به نوع دیگری از جابه‌جایی تعلق دارد.",
  "inventory.reason_written_by_documents":
    "این دلیل را شمارش، مغایرت‌گیری یا موجودی افتتاحیه همراه سند خود ثبت می‌کند. برای اصلاح دستی عدد، دلیل دیگری انتخاب کنید.",
  "inventory.reason_not_an_operators":
    "این دلیل را فروش یا مرجوعی همراه با سفارش خودش ثبت می‌کند. برای اصلاح موجودی از دلیلِ «اصلاح» استفاده کنید.",
  "inventory.stock_below_zero": "این مقدار بیش از موجودی این واحد را خارج می‌کند.",
  "inventory.reason_not_found": "چنین دلیلی وجود ندارد.",
  "inventory.reason_key_invalid": "کلید دلیل فقط حروف کوچک، رقم و زیرخط است.",
  "inventory.reason_key_taken": "دلیل دیگری از این کلید استفاده می‌کند.",
  "inventory.reason_key_immutable": "کلید یک دلیل پس از ایجاد قابل تغییر نیست.",
  "inventory.reason_kind_immutable":
    "نوع یک دلیل قابل تغییر نیست — جابه‌جایی‌ها زیر آن ثبت شده‌اند.",
  "inventory.reason_in_use":
    "جابه‌جایی‌هایی این دلیل را ذکر کرده‌اند، پس حذف نمی‌شود. آن را غیرفعال کنید.",
  "inventory.reason_system_required":
    "این دلیل را سامانه ثبت می‌کند؛ می‌توان نامش را تغییر داد اما حذفش نمی‌شود.",
  "inventory.transfer_same_location": "انتقال به دو محل انبار متفاوت نیاز دارد.",
  "inventory.location_key_taken": "محل انبار دیگری از کلید «{key}» استفاده می‌کند.",
  "inventory.location_is_the_default":
    "موجودی‌ای که محلی برایش تعیین نشده در محل انبار پیش‌فرض نگه داشته می‌شود؛ پس این محل باید در کار بماند.",
  "inventory.location_holds_stock":
    "این محل انبار هنوز از {units} قلم موجودی دارد. ابتدا آن را به محل انبار دیگری منتقل کنید.",
  "inventory.location_being_counted": "شمارش این محل انبار باز است. ابتدا شمارش را ببندید.",
  "inventory.location_retired": "این محل انبار دیگر استفاده نمی‌شود. محل دیگری انتخاب کنید.",
  "inventory.location_holds_less":
    "موجودی این محل انبار کمتر از این مقدار است. محلی را انتخاب کنید که کالا از آن خارج می‌شود.",
  "inventory.location_not_found": "این محل انبار در این سازمان وجود ندارد.",
  "inventory.no_default_location": "این سازمان محل انبار پیش‌فرض ندارد.",
  // --- serial-tracked items (T38.2a, T38.2b) --------------------------------
  "inventory.item_not_found": "چنین قلمی وجود ندارد.",
  "inventory.serial_in_several_organizations":
    "قطعه‌ای با این سریال در چند سازمان وجود دارد. به‌عنوان همان سازمانی که منظورتان است وارد شوید و دوباره بپرسید.",
  "inventory.serial_taken": "قلم دیگری در این فروشگاه همین شمارهٔ سریال را دارد.",
  "inventory.item_state_unchanged": "این قلم هم‌اکنون در همان وضعیت است.",
  "inventory.item_not_holdable": "این قلم از وضعیت فعلی‌اش قابل رزرو نیست.",
  "inventory.serial_not_verified": "این شمارهٔ سریال قابل تأیید نیست.",

  // --- composites (T38.5a, T38.5b) ------------------------------------------
  "inventory.component_cycle": "یک ست نمی‌تواند شامل خودش باشد، نه مستقیم و نه از طریق اجزایش.",
  "inventory.component_too_deep": "ست‌ها حداکثر تا {max} سطح تودرتو می‌شوند.",
  "inventory.component_quantity_positive": "هر ست باید دست‌کم یک عدد از هر جزء را لازم داشته باشد.",

  // --- the back-in-stock waitlist (T38.6a) ----------------------------------

  // --- costing policy (M67 T67.1) -------------------------------------------
  "inventory.costing_method_unknown": "این روش قیمت‌گذاری تمام‌شده در سامانه محاسبه نمی‌شود.",
  "inventory.costing_method_backdated":
    "روش قیمت‌گذاری از تاریخی بعد از روش فعلی اعمال می‌شود. تغییر یک دورهٔ گذشته، ارقامی را که " +
    "پیش‌تر گزارش شده‌اند بازنویسی می‌کند.",
  "inventory.costing_window_unordered": "پایان بازه باید بعد از شروع آن باشد.",

  "inventory.cost_amount_invalid": "بهای تمام‌شده عددی صحیح از واحد فرعی است و منفی نمی‌شود.",
  "inventory.cost_rate_missing":
    "برای آن تاریخ یا پیش از آن، نرخ تبدیلی به ارز دفاتر ثبت نشده است، پس این بها به آن ارز بیان " +
    "نمی‌شود. نرخ را اضافه کنید یا نرخی را که با آن پرداخت کرده‌اید ثبت کنید.",

  "inventory.cost_not_on_outbound":
    "بهای موجودی خارج‌شده از روی روش قیمت‌گذاری محاسبه می‌شود، نه از ورودی. بها را روی جابه‌جایی " +
    "ورود ثبت کنید.",
  "inventory.item_cost_disagrees":
    "این قلم بهای تمام‌شدهٔ ثبت‌شده‌ای دارد که با بهای این جابه‌جایی یکی نیست. هر قلم فیزیکی یک بها دارد.",

  "inventory.movement_not_found": "چنین جابه‌جایی موجودی‌ای وجود ندارد.",
  "inventory.cost_correction_needs_receipt":
    "فقط جابه‌جایی‌ای که موجودی را وارد کرده بهای ثبت‌شده دارد. بهای موجودی خارج‌شده از روی روش " +
    "قیمت‌گذاری محاسبه می‌شود.",

  // --- stocktake (M67 T67.4) -------------------------------------------------
  "inventory.stocktake_nothing_to_count": "چیزی برای شمارش وجود ندارد.",
  "inventory.stocktake_units_not_countable":
    "برخی از این واحدها قابل شمارش نیستند: وجود ندارند، موجودی را پیگیری نمی‌کنند یا بازنشسته‌اند. فهرست آن‌ها در پاسخ آمده است.",
  "inventory.stocktake_counted_at_out_of_range":
    "زمان شمارش نمی‌تواند در آینده یا پیش از گشودن شمارش باشد.",
  "inventory.stocktake_too_many": "یک شمارش حداکثر ۵۰۰۰ واحد دارد. در چند بخش بشمارید.",
  "inventory.stocktake_unit_already_counted":
    "برخی از این واحدها در یک شمارش باز دیگر هستند. ابتدا آن را ببندید یا رها کنید، یا واحدهای دیگری را بشمارید.",
  "inventory.stocktake_not_found": "چنین شمارش موجودی‌ای وجود ندارد.",
  "inventory.stocktake_not_open": "این شمارش موجودی بسته شده است.",
  "inventory.stocktake_count_invalid": "تعداد شمرده‌شده عددی صحیح است و منفی نمی‌شود.",
  "inventory.stocktake_line_not_in_count":
    "این مورد جزو این شمارش نیست. سطری که عکس لحظه‌ای ندارد، رقم مورد انتظاری هم برای مقایسه ندارد.",

  // --- warranty registration (M67 T67.6) -------------------------------------
  "inventory.warranty_not_verified":
    "این شمارهٔ سریال با آن سفارش تأیید نشد. هر دو را بررسی کنید و دوباره تلاش کنید.",
  "inventory.warranty_too_many_attempts": "تلاش‌های بیش از حد. کمی بعد دوباره تلاش کنید.",
  "inventory.warranty_not_found": "برای این قلم گارانتی‌ای ثبت نشده است.",
  "inventory.movement_kind.stock_in.label": "ورود کالا",
  "inventory.movement_kind.stock_in.meaning":
    "کالایی که از بیرون می‌رسد: تحویل تأمین‌کننده، خرید یک قطعه یا موجودی آغاز کار.",
  "inventory.movement_kind.sold_out.label": "فروش",
  "inventory.movement_kind.sold_out.meaning":
    "کالایی که با خرید مشتری از انبار می‌رود. با کامل شدن فروش ثبت می‌شود.",
  "inventory.movement_kind.returned_in.label": "بازگشت از مشتری",
  "inventory.movement_kind.returned_in.meaning": "کالایی که مشتری پس فرستاده و دوباره فروختنی است.",
  "inventory.movement_kind.returned_to_supplier.label": "بازگرداندن به تأمین‌کننده",
  "inventory.movement_kind.returned_to_supplier.meaning":
    "کالایی که به تأمین‌کننده برگردانده می‌شود: معیوب، اشتباه یا فروش‌نرفته.",
  "inventory.movement_kind.written_off.label": "کنار گذاشته‌شده",
  "inventory.movement_kind.written_off.meaning":
    "کالایی که دیگر نیست: آسیب‌دیده، گم‌شده، تاریخ‌گذشته یا دزدیده‌شده. دلیل می‌گوید کدام.",
  "inventory.movement_kind.adjustment.label": "اصلاح موجودی",
  "inventory.movement_kind.adjustment.meaning":
    "اصلاحی که عدد را با موجودی واقعی یکی می‌کند، پس از شمارش یا یک اشتباه پیشین. می‌تواند کم یا زیاد کند.",
  "inventory.reason_label.sale": "فروش به مشتری",
  "inventory.reason_label.sale_cancelled": "لغو فروش پیش از ارسال",
  "inventory.reason_label.reconciliation": "اصلاح پس از مغایرت‌گیری",
  "inventory.reason_label.opening_balance": "موجودی آغازین",
  "inventory.reason_label.delivery": "تحویل تأمین‌کننده",
  "inventory.reason_label.customer_return": "مرجوعی مشتری",
  "inventory.reason_label.faulty_to_supplier": "برگشت کالای معیوب به تأمین‌کننده",
  "inventory.reason_label.damaged": "آسیب‌دیده",
  "inventory.reason_label.lost": "گم‌شده",
  "inventory.reason_label.stolen": "دزدیده‌شده",
  "inventory.reason_label.stocktake": "اصلاح انبارگردانی",
  "inventory.reason_label.cost_correction": "اصلاح بهای خرید",
  "inventory.reason_label.correction": "اصلاح دستی",
  "inventory.reason_label.transfer": "جابه‌جایی میان محل‌های انبار",
};
