/** Persian catalog — memberships, entitlements and gated content (M48). */
export const faMembership: Readonly<Record<string, string>> = {
  // --- plans and categories (T48.1a) ----------------------------------------
  "membership.key_malformed":
    "کلید می‌تواند شامل حروف کوچک انگلیسی، رقم، خط تیره و زیرخط باشد و باید بین ۲ تا ۶۴ نویسه باشد.",
  "membership.name_required": "یک نام وارد کنید.",
  "membership.volume_type_required": "مشخص کنید این طرح بر پایهٔ مدت است، بر پایهٔ سهمیه، یا هر دو.",

  "membership.term_required": "طرحی که بر پایهٔ مدت است، هم به واحد زمان نیاز دارد و هم به تعداد.",
  "membership.term_not_allowed":
    "این طرح با سهمیه محدود می‌شود نه با زمان، پس نمی‌تواند مدت داشته باشد. اگر باید مدت هم داشته باشد، آن را به «هر دو» تغییر دهید.",
  "membership.quota_required": "طرحی که با سهمیه محدود می‌شود به مقدار سهمیه نیاز دارد.",
  "membership.quota_unit_required":
    "مشخص کنید سهمیه بر چه پایه‌ای شمرده می‌شود — دانلود، مقاله، ساعت. مقداری که واحدش معلوم نباشد بعدها قابل تفسیر نیست.",
  "membership.quota_not_allowed":
    "این طرح با زمان محدود می‌شود نه با سهمیه، پس نمی‌تواند سهمیه داشته باشد. اگر باید داشته باشد، آن را به «هر دو» تغییر دهید.",
  "membership.term_count_positive": "مدت طرح باید دست‌کم یک واحد باشد.",
  "membership.term_count_integer": "مدت، عددی صحیح از واحد زمان است.",
  "membership.quota_amount_positive": "مقدار سهمیه باید بزرگ‌تر از صفر باشد.",
  "membership.quota_amount_integer": "سهمیه، عددی صحیح از واحد اعلام‌شده است.",

  "membership.entitlement_unknown":
    "این دسترسی‌ها شناخته‌شده نیستند: {keys}. یک طرح فقط می‌تواند چیزی را واگذار کند که مسیری در سرور واقعاً آن را بررسی می‌کند.",

  "membership.category_key_exists": "دسته‌ای با این کلید از قبل وجود دارد.",
  "membership.category_not_found": "چنین دستهٔ طرحی وجود ندارد.",
  "membership.category_in_use":
    "این دسته هنوز طرح دارد. نخست طرح‌ها را جابه‌جا یا حذف کنید — قاعدهٔ «هر دسته فقط یک عضویت فعال» بر پایهٔ همین دسته بررسی می‌شود.",
  "membership.plan_key_exists": "طرحی با این کلید از قبل وجود دارد.",
  "membership.plan_not_found": "چنین طرحی وجود ندارد.",
  "membership.plan_in_use":
    "کسی این طرح را در اختیار دارد، پس حذف‌شدنی نیست. به‌جای آن غیرفعالش کنید — اشتراک او باید همچنان بگوید چه چیزی خریداری شده است.",
  "membership.product_not_found": "چنین محصولی وجود ندارد.",
  "membership.product_not_a_service":
    "قیمت عضویت از یک محصول خدماتی خوانده می‌شود. محصول فیزیکی موجودی را رزرو می‌کند و در پرداخت روش ارسال می‌خواهد.",
  "membership.customer_group_not_found": "چنین گروه مشتری‌ای وجود ندارد.",

  // --- purchase through the order pipeline (T48.1c) -------------------------
  "membership.account_required":
    "برای خرید عضویت وارد شوید یا حساب بسازید. عضویت به یک حساب تعلق دارد و در سفارش مهمان کسی نیست که به او داده شود.",

  // --- subscriptions (T48.1b) -----------------------------------------------
  "membership.subscription_not_found": "چنین عضویتی وجود ندارد.",
  "membership.subscription_moved":
    "وضعیت این عضویت همین حالا عوض شد. صفحه را تازه کنید و دوباره تلاش کنید.",
  "membership.plan_inactive": "این طرح دیگر ارائه نمی‌شود.",
  "membership.plan_not_on_sale":
    "یکی از عضویت‌های سبد شما دیگر به فروش نمی‌رسد. برای ادامه آن را حذف کنید.",
  "membership.quantity_must_be_one": "عضویت را باید تک‌تک خرید.",
  "membership.grant_reason_required":
    "دلیل اعطای این عضویت را بنویسید. این دلیل به مشتری نشان داده می‌شود و در سابقه می‌ماند.",
  "membership.grant_user_deleted": "حساب این مشتری حذف شده است و عضویت نمی‌گیرد.",
  "membership.grant_ends_in_past": "پایان عضویت باید در آینده باشد.",
  "membership.already_active_in_category":
    "شما در این دسته یک عضویت فعال دارید. پیش از گرفتن عضویت تازه، آن را تغییر دهید یا لغو کنید.",

  // --- the stored mandate (T48.4a) ------------------------------------------
  "membership.mandate_unsupported":
    "روش پرداخت {provider} نمی‌تواند کارت را برای تمدید خودکار ذخیره کند. روش دیگری انتخاب کنید یا هر دوره خودتان عضویت را تمدید کنید.",
  "membership.not_active": "این عضویت فعال نیست.",
  "membership.mandate_not_found": "چنین کارت ذخیره‌شده‌ای وجود ندارد.",
  "membership.mandate_not_chargeable":
    "این کارت ذخیره‌شده دیگر قابل برداشت نیست. برای ادامهٔ تمدید، کارت تازه‌ای اضافه کنید.",
  "membership.mandate_setup_incomplete":
    "ذخیرهٔ این کارت ممکن نشد: درگاه پرداخت سابقه‌ای از آن ندارد. مبلغی برداشت نشد. لطفاً کارت را دوباره وارد کنید.",

  // --- the usage ledger (T48.3a) --------------------------------------------
  "membership.quota_consume_positive":
    "سهمیه در واحدهای کامل مصرف می‌شود و مقدار باید بزرگ‌تر از صفر باشد.",
  "membership.quota_reason_required":
    "بنویسید این مصرف برای چه بوده است. حرکتی که قابل توضیح نباشد بعدها قابل بررسی نیست.",
  "membership.quota_not_metered": "این عضویت سهمیه‌ای برای برداشت ندارد؛ محدودیت آن زمانی است.",
  "membership.quota_exhausted": "تنها {remaining} باقی مانده و {requested} درخواست شده است.",

  // --- operator grant and revoke (T48.1d) -----------------------------------
  "membership.revoke_reason_required":
    "دلیل لغو این عضویت را بنویسید. این دلیل در سابقه می‌ماند و به مشتری نشان داده می‌شود.",

  // --- the customer's own control (T48.4c) ----------------------------------
  "membership.auto_renew_needs_card": "پیش از روشن‌کردن تمدید خودکار، یک کارت اضافه کنید.",
};
