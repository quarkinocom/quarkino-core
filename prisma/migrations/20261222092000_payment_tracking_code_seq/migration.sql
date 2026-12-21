-- F-167: a payment's tracking code is numbered by a database sequence.
--
-- The code was `PAY-<year>-<count of this year's codes + 1>`, so two attempts started
-- together took the same number and one of them gave up after five tries. A sequence
-- hands every caller its own number. It does not restart each year: the year in the
-- code says when it was issued, the number says nothing else, and a code stays unique.
--
-- The first number is the one after the highest already issued, whatever year it was
-- issued in, so no code a customer or a support desk already holds can be given again.
CREATE SEQUENCE "payment_transactions_tracking_seq" AS BIGINT;

SELECT setval(
    '"payment_transactions_tracking_seq"',
    COALESCE(
      (SELECT MAX(CAST(SUBSTRING("tracking_code" FROM '^PAY-[0-9]{4}-([0-9]+)$') AS BIGINT))
         FROM "payment_transactions"
        WHERE "tracking_code" ~ '^PAY-[0-9]{4}-[0-9]+$'),
      0
    ) + 1,
    false
);
