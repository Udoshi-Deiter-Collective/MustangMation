-- 0002_idempotency_owner: fence idempotency-key executors with an owner token (forward-only, additive).
-- Every begin that hands out a key (first insert or lock-lapse takeover) writes a fresh owner; heartbeat, complete
-- and release only act when the owner still matches, so a superseded executor can never finish or delete the row
-- that now belongs to the executor that took it over. Rows written before this migration keep owner = null and can
-- only be taken over, never completed by new code.
alter table studio.idempotency_keys add column owner uuid;
