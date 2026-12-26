/** Persian catalog — checkout & payment (M27 T27.8 batch C). */
export const faCheckout: Readonly<Record<string, string>> = {
  "checkout.signin_required": "برای تکمیل سفارش لطفاً وارد شوید.",
  "checkout.terms_required": "برای ثبت سفارش باید شرایط را بپذیرید.",
  "checkout.email_required": "برای تسویه‌حساب یک نشانی ایمیل الزامی است.",
  "checkout.account_email_required":
    "حساب شما ایمیل و تلفن تأییدشده ندارد. برای رسید و خبرهای این سفارش یک ایمیل وارد کنید.",
  "checkout.phone_required": "برای تسویه‌حساب شمارهٔ تلفن الزامی است.",
  "checkout.contact_required": "برای تسویه‌حساب یک ایمیل یا شمارهٔ تلفن وارد کنید.",
  "checkout.email_required_for_download":
    "فایل دانلودی با ایمیل فرستاده می‌شود. یک ایمیل وارد کنید، یا وارد حساب شوید تا آن را در حسابتان ببینید.",
  "checkout.shipping_option_invalid": "یک گزینهٔ ارسال معتبر انتخاب کنید.",
  "checkout.field_required": "این اطلاعات برای تسویه لازم است.",
  "checkout.digital_requires_account":
    "فایل‌ها فقط به دارندگان حساب کاربری فروخته می‌شوند. لطفاً وارد شوید یا حساب بسازید.",
  "checkout.shipping_address_required": "برای تحویل درب منزل یک نشانی ارسال الزامی است.",
  "checkout.billing_country_required":
    "کشور صورت‌حساب خود را وارد کنید: مالیات فایل‌ها و خدمات بر اساس محل شما محاسبه می‌شود.",
  "checkout.shipping_service_required":
    "این شرکت ارسال بیش از یک سرویس دارد. لطفاً یکی را انتخاب کنید.",
  "checkout.shipping_option_unavailable": "آن گزینهٔ ارسال برای مقصد شما در دسترس نیست.",
  "checkout.piece_unavailable": "یکی از قطعات سبد خرید شما دیگر در دسترس نیست.",
  // پرداخت سفارش قبلی همین سبد در جریان است (#275).
  "checkout.payment_in_flight":
    "سفارش قبلی شما از این سبد در حال پرداخت است. ابتدا آن پرداخت را تمام یا لغو کنید.",
  "checkout.in_progress": "این سبد همین حالا در حال ثبت سفارش است. لطفاً دوباره تلاش کنید.",
  // بازه‌ها، اسلات‌ها و فیلدهای اختصاصی تحویل (T29.22).
  "checkout.delivery_window_missing": "برای این روش هنوز بازهٔ تحویلی تنظیم نشده است.",
  "checkout.delivery_form_missing":
    "این روش اطلاعات تحویلی می‌خواهد که هنوز تنظیم نشده است. لطفاً روش دیگری انتخاب کنید یا با ما تماس بگیرید.",
  "checkout.delivery_slot_required": "لطفاً تاریخ و بازهٔ زمانی تحویل را انتخاب کنید.",
  "checkout.delivery_slot_invalid": "آن بازهٔ تحویل برای این روش معتبر نیست.",
  "checkout.delivery_slot_not_that_day": "آن بازهٔ تحویل در روزی که انتخاب کردید ارائه نمی‌شود.",
  "checkout.delivery_date_unavailable":
    "آن تاریخ تحویل در دسترس نیست — لطفاً تاریخ دیگری انتخاب کنید.",
  "checkout.delivery_slot_full":
    "ظرفیت آن بازهٔ تحویل همین حالا تکمیل شد — لطفاً بازهٔ دیگری انتخاب کنید.",
  "checkout.delivery_fields_invalid": "برخی جزئیات تحویل نیاز به بررسی دارند.",
  "checkout.order_not_payable": "این سفارش دیگر قابل پرداخت نیست.",
  "checkout.price_changed":
    "مبلغ کل هنگام تسویه تغییر کرد — حالا {actual} است به‌جای {expected}. لطفاً بررسی و تأیید کنید.",
};
