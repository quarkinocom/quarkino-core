/** Persian catalog — change history, timelines, remarks and labels (M37). */
export const faHistory: Readonly<Record<string, string>> = {
  // --- the read surface -----------------------------------------------------
  "history.target_not_tracked": "برای «{targetType}» تاریخچهٔ تغییرات نگه‌داری نمی‌شود.",
  "history.target_not_found": "چنین رکوردی وجود ندارد.",
  "history.not_restorable": "رکوردهای نوع «{targetType}» قابل بازگردانی نیستند.",
  "history.values_not_recorded":
    "این فیلد فقط به‌عنوان «تغییر کرد» ثبت شده و مقدارش نگه‌داری نشده است، پس چیزی برای بازگرداندن وجود ندارد.",
  "history.value_truncated":
    "این مقدار کوتاه‌شده ثبت شده است؛ بازگرداندنش فقط بخشی از آن را ذخیره می‌کند.",
  "history.creation_not_restorable":
    "آن تغییر خودِ ایجاد رکورد بود و مقدار قبلی‌ای برای بازگرداندن ندارد.",
  "history.value_no_longer_valid": "مقدار ثبت‌شده با قواعد فعلی این تنظیم سازگار نیست.",
  "history.restore_belongs_to_the_instance":
    "بازگرداندن یک تنظیم مقدار خودِ سامانه را تغییر می‌دهد و بیرون از سازمان‌ها انجام می‌شود.",
  "history.field_values_not_recorded": "جست‌وجوی مقدار برای «{field}» ممکن نیست.",
  "history.batch_not_found": "چنین تغییری وجود ندارد.",
  "history.field_not_in_batch": "«{field}» در آن تغییر عوض نشده بود.",
  "history.nothing_to_restore": "در آن تغییر چیزی برای بازگرداندن وجود ندارد.",

  // --- field labels ---------------------------------------------------------
  "history.field.user.email": "نشانی ایمیل",
  "history.field.user.pendingEmail": "ایمیل در انتظار تأیید",
  "history.field.user.firstName": "نام",
  "history.field.user.lastName": "نام خانوادگی",
  "history.field.user.phone": "شمارهٔ تماس",
  "history.field.user.username": "نام کاربری",
  "history.field.user.panelLocale": "زبان پیشخوان",
  "history.field.user.marketingConsent": "رضایت دریافت پیام‌های تبلیغاتی",
  "history.field.user.locale": "زبان سایت",
  "history.field.user.status": "وضعیت حساب",
  "history.field.user.role": "نقش حساب",

  "history.field.order.stateKey": "وضعیت سفارش",
  "history.field.order.paymentStatus": "وضعیت پرداخت",
  "history.field.order.totalCents": "مبلغ کل",
  "history.field.order.subtotalCents": "جمع اقلام",
  "history.field.order.discountCents": "تخفیف",
  "history.field.order.shippingCents": "هزینهٔ ارسال",
  "history.field.order.vatCents": "مالیات بر ارزش افزوده",
  "history.field.order.couponCode": "کد تخفیف",
  "history.field.order.currency": "واحد پول",
  "history.field.order.deliveryType": "نوع تحویل",
  "history.field.order.shippingMethodTitle": "روش ارسال",
  "history.field.order.shippingCourier": "پیک",
  "history.field.order.shipTo": "نشانی تحویل",
  "history.field.order.deliveryRequest": "درخواست تحویل",
  "history.field.order.email": "ایمیل سفارش",

  "history.field.entry.title": "عنوان",
  "history.field.entry.slug": "نامک",
  "history.field.entry.status": "وضعیت",
  "history.field.entry.locale": "زبان",
  "history.field.entry.publishedAt": "زمان انتشار",
  "history.field.entry.scheduledPublishAt": "زمان‌بندی انتشار",
  "history.field.entry.scheduledUnpublishAt": "زمان‌بندی لغو انتشار",
  "history.field.entry.sortOrder": "ترتیب نمایش",
  "history.field.entry.authorId": "نویسنده",
  "history.field.entry.deletedAt": "انتقال به زباله‌دان",

  "history.field.role_assignment.roleId": "نقش",
  "history.field.role_assignment.userId": "حساب",
  "history.field.role_assignment.expiresAt": "انقضای دسترسی",

  "history.field.role_capability.roleId": "نقش",
  "history.field.role_capability.capability": "دسترسی",

  "history.field.setting.value": "مقدار",
  "history.field.setting.group": "گروه",
  "history.field.setting.label": "برچسب",
  "history.field.setting.isPublic": "قابل خواندن به‌صورت عمومی",

  // --- timelines (M37 T37.2) ------------------------------------------------
  "timeline.target_not_supported": "برای «{targetType}» خط زمانی نگه‌داری نمی‌شود.",
  "timeline.target_not_found": "چنین رکوردی وجود ندارد.",
  "timeline.node_not_found": "چنین رویدادی در خط زمانی وجود ندارد.",
  "timeline.kind_not_declared": "«{kind}» رویداد تعریف‌شده‌ای برای {targetType} نیست.",
  "timeline.kind_not_confirmable": "«{kind}» چیزی نیست که بتوان آن را تأیید کرد.",
  "timeline.already_confirmed": "این رویداد پیش‌تر تأیید شده است.",
  "timeline.order.fulfilment.packed": "بسته‌بندی شد",
  "timeline.order.fulfilment.handed_to_courier": "تحویل پیک شد",
  "timeline.order.note.recorded": "یادداشت ثبت شد",
  "timeline.case.review.documents_received": "مدارک دریافت شد",
  "timeline.case.note.recorded": "یادداشت ثبت شد",
  "timeline.entry.review.requested": "درخواست بازبینی",
  "timeline.entry.review.approved": "بازبینی تأیید شد",
  "timeline.entry.note.recorded": "یادداشت ثبت شد",

  // --- remarks (M37 T37.3) --------------------------------------------------
  "remark.target_not_supported": "برای «{targetType}» یادداشت داخلی نگه‌داری نمی‌شود.",
  "remark.target_not_found": "چنین رکوردی وجود ندارد.",
  "remark.not_found": "چنین یادداشتی وجود ندارد.",
  "remark.parent_not_found": "یادداشتی که به آن پاسخ داده‌اید روی این رکورد وجود ندارد.",
  "remark.not_yours": "فقط نویسندهٔ یادداشت می‌تواند آن را تغییر دهد یا حذف کند.",

  // --- labels (M37 T37.4) ---------------------------------------------------
  "label.not_yours_to_use": "برچسب «{key}» تنها برای اپراتورهای مشخصی مجاز است.",
  "label.unknown_operator": "یکی از آن حساب‌ها مدیر نیست.",
  "label.not_found": "چنین برچسبی وجود ندارد.",
  "label.owner_not_found": "این رکورد وجود ندارد.",
  "label.parent_not_found": "برچسب والد وجود ندارد.",
  "label.key_exists": "برچسبی با کلید «{key}» از قبل وجود دارد.",
  "label.key_must_be_snake_case": "کلید برچسب باید با حروف کوچک و زیرخط نوشته شود.",
  "label.unknown_owner_type": "این نوع رکورد قابل برچسب‌گذاری نیست.",
  "label.not_applicable": "این برچسب برای آن نوع رکورد تعریف نشده است.",
  "label.not_applicable_to": "برچسب «{key}» را نمی‌توان روی {ownerType} گذاشت.",
  "label.too_deep": "برچسب‌ها حداکثر تا {max} سطح می‌توانند تودرتو باشند.",
  "label.bulk_requires_label": "برای عملیات گروهی برچسب، پارامتر «label» لازم است.",
};
