/** Persian catalog — menus (M27 T27.9 batch D). */
export const faMenu: Readonly<Record<string, string>> = {
  "menu.menu_not_found": "منو پیدا نشد.",
  "menu.too_many_slugs": "تعداد منوهای درخواستی بیش از حد است (حداکثر {max}).",
  "menu.iconassetid_does_not_reference_a_known": "iconAssetId به یک فایل شناخته‌شده اشاره نمی‌کند.",
  "menu.menu_item_not_found": "آیتم منو پیدا نشد.",
  "menu.an_item_cannot_be_its_own": "یک آیتم نمی‌تواند والد خودش باشد.",
  "menu.cannot_move_an_item_under_its": "نمی‌توان یک آیتم را زیر زیرمجموعهٔ خودش منتقل کرد.",
  "menu.all_ids_must_be_existing_siblings":
    "ترتیب تازه باید همهٔ آیتم‌های زیر این والد را، هرکدام دقیقاً یک بار، فهرست کند. ترتیب ناقص بخشی " +
    "را جابه‌جا می‌کند و بقیه را سر جای قبلی می‌گذارد.",
  "menu.a_menu_with_that_slug_already": "منویی با این اسلاگ از قبل وجود دارد.",
  "menu.a_none_heading_item_must_not": "یک آیتم NONE (سرتیتر) نباید `href` داشته باشد.",
  "menu.provide_either_iconslug_or_iconassetid_not":
    "فقط یکی از iconSlug یا iconAssetId را بدهید، نه هر دو را.",
  "menu.parent_item_does_not_belong_to": "آیتم والد به این منو تعلق ندارد.",
  "menu.link_requires_href": "یک آیتم {linkType} به `href` نیاز دارد.",
  "menu.href_empty": "مقصد این آیتم را وارد کنید.",
  "menu.href_too_long": "این پیوند بیش از حد طولانی است.",
  "menu.href_malformed": "این یک مسیر یا نشانی وب نیست.",
  "menu.href_not_a_path":
    "پیوندی که با دو اسلش شروع شود به سایت دیگری اشاره می\u200cکند. برای صفحه\u200cای در همین سایت یک اسلش بگذارید، و برای بیرونی نشانی کامل را وارد کنید.",
  "menu.href_scheme_not_allowed":
    "پیوند منو باید یک نشانی http یا https باشد، یا مسیری در همین سایت.",
  "menu.href_has_userinfo":
    "پیوند نمی\u200cتواند پیش از نام سایت نام کاربری یا رمز عبور داشته باشد.",
  "menu.href_must_be_internal":
    "آیتم INTERNAL به مسیری در همین سایت پیوند می\u200cخورد و با یک اسلش شروع می\u200cشود.",
  "menu.href_must_be_external":
    "آیتم EXTERNAL به نشانی کامل وب پیوند می\u200cخورد و با http:// یا https:// شروع می\u200cشود.",
  "menu.too_deep": "آیتم‌های منو نمی‌توانند بیش از {max} سطح تودرتو شوند.",
};
