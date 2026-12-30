/**
 * Persian catalog — content's side of M45 and M61: duplicating an entry, the
 * assist actions, and the review a machine-written entry needs. Mirrors
 * `en/automation.ts` key for key; the parity test fails on any key present in
 * one locale and missing from the other.
 */
export const faContentAutomation: Readonly<Record<string, string>> = {
  // --- duplication (T45.1) --------------------------------------------------
  "entry.duplicate_too_deep":
    "زیرشاخه‌های این مطلب بیش از {depth} سطح عمق دارند. بخش کوچک‌تری از درخت را کپی کنید — کپی ناقص کامل به نظر می‌رسد و نیست.",
  "entry.duplicate_count_out_of_range": "بین ۱ تا {max} نسخه درخواست کنید.",
  "entry.duplicate_scope_invalid":
    "دامنهٔ کپی موردی را نام می‌برد که جزو اجزای یک نسخهٔ تکراری نیست، یا مقداری غیر از بله/خیر به آن داده است.",
  "entry.machine_output_needs_human":
    "این مطلب فیلدهایی دارد که ماشین نوشته است؛ انتشار آن فقط با اقدام فردی که آن‌ها را بازبینی کرده ممکن است.",
  // --- the assist actions (T45.3) -------------------------------------------
  "assist.action_label.draft_description": "پیش‌نویس توضیحات",
  "assist.action_description.draft_description":
    "از مشخصات ثبت‌شدهٔ همین محتوا، پیش‌نویسی برای توضیحات می‌نویسد.",
  "assist.action_label.summarise_excerpt": "خلاصه برای فهرست",
  "assist.action_description.summarise_excerpt":
    "متن را برای نمایش در فهرست کوتاه می‌کند و چیزی به آن نمی‌افزاید.",
  "assist.action_label.propose_alt_text": "پیشنهاد متن جایگزین تصویر",
  "assist.action_description.propose_alt_text":
    "متن جایگزین تصویر را از محتوای پیرامونش پیشنهاد می‌دهد و خود تصویر را نمی‌بیند.",
  "assist.action_label.describe_image": "توصیف تصویر برای متن جایگزین",
  "assist.action_description.describe_image":
    "خود تصویر را به یک سرویس هوش مصنوعی نشان می‌دهد و متن جایگزین پیشنهاد می‌کند. تصویر خصوصی پذیرفته نمی‌شود.",
  "assist.action_label.propose_seo": "پیشنهاد عنوان و توضیح برای موتورهای جستجو",
  "assist.action_description.propose_seo":
    "عنوان و توضیح نتیجهٔ جستجو را از متن همین محتوا می‌نویسد.",
  "assist.action_label.suggest_terms": "پیشنهاد دسته و برچسب",
  "assist.action_description.suggest_terms":
    "از میان موارد موجود، آن‌هایی را که به این محتوا می‌خورند پیشنهاد می‌دهد و مورد تازه نمی‌سازد.",
  "assist.action_unknown": "کنش کمکی با این نام وجود ندارد.",
  "assist.published_needs_publish":
    "این صفحه روی سایت است و پذیرفتن پاسخ، آن را تا زمان بازبینی از سایت برمی‌دارد. از کسی بخواهید که اجازهٔ انتشار دارد.",
  "assist.value_required":
    "این کنش به مقداری برای نگه‌داشتن نیاز دارد. فقط متن جایگزین می‌تواند خالی (تزئینی) بماند.",
  "assist.suggested_term_unknown": "پیشنهاد، دسته‌ای را نام برده که وجود ندارد: {name}.",
  "assist.provider_cannot_generate":
    "ارائه‌دهندهٔ پیکربندی‌شده توان تولید متن ندارد؛ آن یک آداپتور ترجمه است. برای هدف کمکی یک ارائه‌دهندهٔ تولید پیکربندی کنید.",
  // --- alt text from the image itself (M61 T61.8) ---------------------------
  "assist.asset_required": "این کنش یک تصویر را توصیف می‌کند — دارایی موردنظر را نام ببرید.",
  "assist.asset_not_applicable": "این کنش از متن نوشته کار می‌کند و دارایی نمی‌پذیرد.",
  "assist.asset_not_image": "فقط دارایی تصویری قابل توصیف است.",
  "assist.private_asset":
    "این دارایی خصوصی است و هرگز برای ارائه‌دهنده فرستاده نمی‌شود. توصیف آن یعنی نوشتن متن جایگزین به دست خودتان.",
  "assist.asset_too_large": "این تصویر برای ارسال جهت توصیف بیش از حد بزرگ است.",
  "assist.image_description_disabled":
    "توصیف تصویر برای این سامانه خاموش است. روشن‌کردن آن یعنی خود تصویر برای ارائه‌دهندهٔ بینایی پیکربندی‌شده فرستاده می‌شود.",
  "assist.provider_cannot_describe":
    "ارائه‌دهندهٔ پیکربندی‌شده توان توصیف تصویر ندارد. برای هدف بینایی یک ارائه‌دهندهٔ بینایی پیکربندی کنید.",
  // --- translation review (T61.7) ------------------------------------------
  "entry.needs_review":
    "این نوشته متن ترجمه‌شده با ماشین دارد که هنوز بازبینی نشده است. ابتدا آن را در صف بازبینی ترجمه تأیید کنید.",
};
