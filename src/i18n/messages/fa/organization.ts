/** Persian catalog — organisations, memberships and invitations (M33 T33.4c). */
export const faOrganization: Readonly<Record<string, string>> = {
  "organization.not_found": "سازمان پیدا نشد.",
  "organization.member_not_found": "این شخص عضو این سازمان نیست.",
  "organization.key_already_exists": "سازمانی با کلید «{key}» از قبل وجود دارد.",
  "organization.suspend_before_deleting":
    "پیش از حذف، این سازمان را تعلیق کنید. حذف، {members} عضو، {orders} سفارش، {entries} محتوا و هر چیز دیگری را که به آن تعلق دارد پاک می‌کند و برگشت‌پذیر نیست.",
  "organization.root_cannot_be_deleted": "سازمان ریشه قابل حذف نیست.",
  "organization.root_cannot_be_rekeyed": "کلید سازمان ریشه قابل تغییر نیست.",
  "organization.root_cannot_be_suspended": "سازمان ریشه قابل تعلیق نیست.",
  "organization.cannot_leave_root":
    "اعضا را نمی‌توان از سازمان ریشه حذف کرد؛ به‌جای آن تعلیق کنید.",
  "organization.would_leave_no_administrator": "با این کار سازمان بدون مدیر می‌ماند.",
  "organization.already_a_member": "این نشانی از قبل عضو این سازمان است.",
  "organization.invitation_email_required": "دعوت‌نامه به یک نشانی ایمیل نیاز دارد.",
  "organization.invitation_already_pending":
    "برای این نشانی دعوت‌نامه‌ای در انتظار است. پیش از ارسال دوباره، آن را باطل کنید.",
  "organization.invitation_not_found": "دعوت‌نامه پیدا نشد.",
  "organization.invitation_already_accepted": "این دعوت‌نامه قبلاً پذیرفته شده است.",
  "organization.invitation_revoked": "این دعوت‌نامه باطل شده است.",
  "organization.invitation_expired": "این دعوت‌نامه منقضی شده است. دعوت‌نامه تازه بخواهید.",
  "organization.invitation_organization_inactive": "این سازمان فعال نیست.",
  "organization.invitation_membership_suspended":
    "عضویت شما در این سازمان معلق است. یکی از مدیران آن می‌تواند دوباره فعالش کند.",
  "organization.instance_only":
    "این مورد میان همهٔ سازمان‌ها مشترک است. برای کار با آن در سازمان اصلی خودِ نمونه فعالیت کنید.",
  "organization.platform_admin_required": "فقط مدیر پلتفرم می‌تواند این کار را انجام دهد.",
  "organization.storefront_key_not_found": "کلید فروشگاه پیدا نشد.",
  "organization.form_store_unavailable":
    "این کار به یک فرم نیاز دارد و این سامانه اکنون نمی‌تواند فرم‌ها را بخواند: ماژولی که آن‌ها را نگه می‌دارد فعال نیست. گزینهٔ دیگری را انتخاب کنید.",
  "storefront.unknown_key":
    "این کلید فروشگاه شناخته‌شده نیست. کلیدی را که فروشگاه در x-storefront-key می‌فرستد بررسی کنید.",
};
