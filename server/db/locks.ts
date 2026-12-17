/**
 * Writers to a change-feed table (anything carrying change_seq) hold WRITER_LOCK for the whole transaction.
 * nextval() hands out sequence numbers in call order, not commit order, so without the lock a reader that
 * remembers "everything up to seq N" could skip a lower-numbered row that commits later. Serialising
 * writers makes commit order equal change_seq order.
 */
export const WRITER_LOCK = 7243001;
export const FIRST_START_LOCK = 7243002;
export const MIGRATION_LOCK = 7243003;
export const BACKUP_LOCK = 7243004;
/** Serializes changes that must keep at least one active admin (role changes, disable). */
export const USERS_LOCK = 7243005;
