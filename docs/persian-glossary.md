# Persian glossary

The words the Persian catalogues use, one for each thing (#221). The API's messages follow it, and
the admin panel's own texts and the storefronts can follow it too, so that an operator meets the
same word for the same thing on every screen.

Write Persian the way the operator of a shop speaks: short, plain sentences, the everyday word
over the bookish one, and the polite plural (`کنید`, `بزنید`) when the reader is asked to do
something. Name a thing by the words of its form, never by its property: «نشانی صفحه», not
`config.pathPattern`, and say which button or box to change rather than which parameter to send.
Only what the reader types letter by letter (a command, a server variable, a setting's value) stays
in Latin letters inside backticks, and such a message is on the list of
`test/contract/operator-sentences.test.ts` with its reason.
`test/contract/persian-catalogue.test.ts` refuses a Persian message with an English word left in its
prose, and one of the words under "Not" that are never right; where the English says "instance" or
"department", it asks for «سامانه» or «دپارتمان». `src/i18n/persian-text.ts` says what may stay in Latin letters.

## Terms

| English                              | Persian          | Not                                  | Note                                                                                   |
| ------------------------------------ | ---------------- | ------------------------------------ | -------------------------------------------------------------------------------------- |
| instance (the installed system)      | سامانه           | نمونه، اینستنس، نصب، نسخه            | نمونه is kept for a statistical sample and in «برای نمونه» (for example).              |
| operator                             | اپراتور          |                                      | Whoever runs the instance. Distinct from an administrator of an organisation.          |
| administrator                        | مدیر             |                                      | The super admin is «مدیر ارشد».                                                        |
| organisation                         | سازمان           |                                      |                                                                                        |
| account                              | حساب             |                                      |                                                                                        |
| user                                 | کاربر            |                                      |                                                                                        |
| customer                             | مشتری            |                                      | خریدار is the buyer of one sale.                                                       |
| order                                | سفارش            |                                      |                                                                                        |
| cart                                 | سبد خرید         |                                      |                                                                                        |
| product                              | محصول            | کالا, where a product is meant       | Plural «محصولات».                                                                      |
| item, piece, goods                   | کالا             |                                      | A line of an order, a physical piece, goods in stock.                                  |
| variant                              | گونه             |                                      |                                                                                        |
| stock                                | موجودی           |                                      | The warehouse is «انبار».                                                              |
| coupon, discount code                | کد تخفیف         | کوپن                                 | Plural «کدهای تخفیف».                                                                  |
| refund                               | بازپرداخت        | بازگشت وجه                           |                                                                                        |
| payment                              | پرداخت           |                                      |                                                                                        |
| invoice                              | فاکتور           | صورت‌حساب                            | صورت‌حساب is billing (billing address, billing period) and a messenger's invoice.      |
| billing                              | صورت‌حساب        | صورتحساب                             | Always with the half-space.                                                            |
| shipping                             | ارسال            |                                      |                                                                                        |
| tax                                  | مالیات           |                                      |                                                                                        |
| tax class                            | کلاس مالیاتی     | دستهٔ مالیاتی، رده، طبقه              | «دستهٔ مالیاتی» is a report's tax treatment (taxed, reverse charge, export, exempt).    |
| tax zone                             | منطقهٔ مالیاتی    | زون                                  |                                                                                        |
| wallet                               | کیف پول          | کیف‌پول                              | Two words.                                                                             |
| store credit                         | اعتبار فروشگاهی  |                                      |                                                                                        |
| ticket                               | تیکت             |                                      | A helpdesk conversation.                                                               |
| department                           | دپارتمان         | واحد                                 | واحد is a unit (of measure, of the code).                                              |
| case                                 | پرونده           |                                      | A user case, which is not a ticket.                                                    |
| password                             | رمز عبور         | گذرواژه                              | Plural «رمزهای عبور».                                                                  |
| one-time code                        | کد یک‌بارمصرف    |                                      |                                                                                        |
| address (postal or web)              | نشانی            | آدرس                                 |                                                                                        |
| settings                             | تنظیمات          |                                      | پیکربندی is a configuration object (a channel's, a content type's).                    |
| promotion (the coupon rulebook)      | طرح تخفیف        | قانون‌نامه، پیشنهاد                  | The rules several discount codes share.                                                |
| export                               | خروجی            | برون‌بری                             | The verb is «خروجی گرفتن». Goods leaving the country are «صادرات».                     |
| import                               | ورودی            | درون‌بری، درون‌ریزی، واردسازی        | The verb is «وارد کردن». Beside content, where «ورودی» is also an entry, use the verb. |
| file                                 | فایل             | پرونده                               | پرونده is a user case.                                                                 |
| stock location                       | محل انبار        | مکان، مکان انبار، انبار alone        | «محل» alone once the sentence has said «محل انبار». مکان is a place on the map.        |
| storage location                     | محل ذخیره‌سازی   |                                      | «محل» alone beside it.                                                                 |
| push notification                    | اعلان فوری       | اعلان فشاری، اعلان مرورگر، اعلان پوش |                                                                                        |
| approved pattern (of a text gateway) | الگو             | پترن                                 |                                                                                        |
| chat, conversation                   | گفتگو            | گفت‌وگو                              |                                                                                        |
| credit note                          | اعلامیهٔ بستانکار | برگهٔ اعتباری، برگهٔ بستانکار(ی)       | Plural «اعلامیه‌های بستانکار».                                                         |
| upload policy                        | سیاست بارگذاری   | قانون بارگذاری، قاعدهٔ بارگذاری       |                                                                                        |
| taxonomy, vocabulary                 | طبقه‌بندی        | واژگان، دسته‌بندی                    | A list's own words for its columns may be «واژگان ستونی».                              |
| term (of a taxonomy)                 | دسته             | ترم، اصطلاح، واژه                    | A glossary's term is «واژه».                                                           |
| status                               | وضعیت            |                                      | حالت is a mode.                                                                        |
| not found                            | «… پیدا نشد.»    | «… یافت نشد.»                        |                                                                                        |

## Places

The levels of a place are named as the reader says them: قاره (continent), کشور (country), استان
(province), شهر (city), شهرک (town), محله (neighbourhood). A refusal that names a level reads it from
the catalogue (`geo.level.*`), never as the code spells it.

## Adding a term

Add a row when a new thing gets a name on a screen. When a word is already used two ways, pick the
one an operator would say, change the catalogues to it in the same pull request, and list the other
under "Not".
