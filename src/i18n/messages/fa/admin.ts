/** Persian catalog — admin (bulk / saved views) (M27 T27.9 batch D). */
export const faAdmin: Readonly<Record<string, string>> = {
  "admin.provide_at_least_one_id": "حداقل یک شناسه بدهید.",
  "admin.saved_view_query_is_too_large": "‏`query` نمای ذخیره‌شده بیش از حد بزرگ است.",
  "admin.saved_view_not_found": "نمای ذخیره‌شده یافت نشد.",
  // A report favourite names a report the caller may run (#406).
  "admin.saved_view_report_unknown": "گزارشی با این کلید که شما بتوانید اجرا کنید وجود ندارد.",
  "admin.only_the_owner_may_modify_a": "فقط مالک می‌تواند یک نمای ذخیره‌شده را تغییر دهد.",
  "admin.a_saved_view_needs_a_name": "یک نمای ذخیره‌شده به نام نیاز دارد.",
  "admin.a_saved_view_with_that_name": "نمای ذخیره‌شده‌ای با این نام از قبل وجود دارد.",
  "admin.params_status_must_be_a_status": "‏`params.status` باید یک کلید وضعیت باشد.",
  "admin.params_status_must_be_a_valid": "‏`params.status` باید یک وضعیت سفارش معتبر باشد.",
  "admin.params_status_must_be_a_valid_2": "‏`params.status` باید یک وضعیت ارسال معتبر باشد.",
  "admin.unknown_resource": 'منبع ناشناخته: "{resource}"',
  "admin.missing_capability_resource": 'دسترسی لازم برای منبع "{resource}" وجود ندارد.',
  "admin.unknown_action": 'کنش ناشناخته "{action}" برای منبع "{resource}".',
  "admin.missing_capability_action": 'دسترسی لازم برای کنش "{action}" وجود ندارد.',
  "admin.unknown_nav_item": 'آیتم ناوبری ناشناخته یا غیرمجاز: "{key}"',
  "admin.unknown_nav_group": 'گروه ناوبری ناشناخته: "{group}"',
  "admin.too_many_ids": "شناسه‌های بیش از حد (حداکثر {max}).",
  "admin.selection_not_visible": "انتخاب شامل {count} رکوردی است که اجازهٔ دیدنشان را ندارید.",
  "role.not_found": "نقش پیدا نشد.",
  "role.key_already_exists": "نقشی با کلید «{key}» از قبل وجود دارد.",
  "role.unknown_capability": "دسترسی ناشناخته: {capabilities}",
  // #989
  "role.capability_granted_twice":
    "هر دسترسی فقط یک بار قابل اعطاست. بیش از یک بار آمده: {capabilities}",
  "role.unknown_role": "نقش ناشناخته: {roles}",
  "role.still_assigned":
    "این نقش هنوز در اختیار {count} حساب است. ابتدا با `reassignTo` آن‌ها را به نقش دیگری منتقل کنید.",
  "role.system_role_cannot_be_deleted": "نقش سیستمی حذف‌شدنی نیست — اینستنس آن را فراهم می‌کند.",
  "role.system_role_edit_would_be_undone":
    "مقدار {fields} در نقش‌های سیستمی را خود سامانه تعیین می‌کند و در به‌روزرسانی بعدی بازگردانده می‌شود. برای تغییر آن‌ها نقش جداگانه‌ای بسازید.",
  "role.reassignment_target_not_found": "نقشی که باید دارندگان به آن منتقل شوند پیدا نشد.",
  "role.cannot_reassign_to_itself": "یک نقش را نمی‌توان به خودش منتقل کرد.",
  "role.cannot_grant_capability_you_lack":
    "نمی‌توانید دسترسی‌ای را بدهید که خودتان ندارید: {capabilities}",
  "role.cannot_act_on_role_at_or_above_your_level":
    "روی نقش «{role}» نمی‌توانید عمل کنید — رتبه‌اش برابر یا بالاتر از شماست.",
  "role.system_role_cannot_be_rekeyed":
    "کلید نقش سیستمی تغییرپذیر نیست — کد و seedها با همان کلید به آن ارجاع می‌دهند.",
  "role.would_lock_the_instance_out":
    "رد شد: با این تغییر هیچ حسابی برای مدیریت اینستنس باقی نمی‌ماند.",
  "impersonation.not_permitted_against_this_account": "اجازه ورود به این حساب را ندارید.",
  "role.assignment_not_found": "این حساب چنین نقشی ندارد.",
  "audit.log_not_found": "چنین ردی در گزارش ممیزی وجود ندارد.",
  "privacy.requests_instance_only":
    "درخواست‌های حریم خصوصی متعلق به کل نمونه است. برای دیدن آن‌ها در سازمان اصلی خودِ نمونه فعالیت کنید.",
};
