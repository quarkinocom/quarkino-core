-- F-286: the hash of a six-digit phone-change code is not unique across accounts.
-- Two open changes can hold the same code; the lookup is scoped to the person.
DROP INDEX "users_pending_phone_code_hash_key";
