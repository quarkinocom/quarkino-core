/** Persian catalog — an organisation's departments and their members (#181). */
export const faDepartment: Readonly<Record<string, string>> = {
  "department.not_found": "دپارتمان پیدا نشد.",
  "department.key_taken": "این سازمان از قبل دپارتمانی با کلید «{key}» دارد.",
  "department.member_not_found": "این شخص عضو این دپارتمان نیست.",
  "department.member_not_in_organization":
    "این شخص عضو فعال این سازمان نیست. نخست او را به سازمان دعوت کنید یا عضویتش را دوباره فعال کنید.",
  "department.already_a_member": "این شخص از قبل عضو این دپارتمان است.",
  "department.in_use":
    "{count} رکورد هنوز از این دپارتمان استفاده می‌کنند. آن‌ها را به دپارتمان دیگری منتقل کنید یا به‌جای حذف، این دپارتمان را غیرفعال کنید.",
  "department.has_open_work":
    "این دپارتمان هنوز {count} مورد باز دارد. دپارتمان فعال دیگری را برای انتقال آن‌ها نام ببرید (reassignTo)، یا نخست آن‌ها را ببندید.",
  "department.reassign_target_invalid":
    "کارهای باز را فقط می‌توان هنگام غیرفعال‌کردن این دپارتمان، به دپارتمان فعال دیگری از همین سازمان منتقل کرد.",
};
