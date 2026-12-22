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
/** Serializes job claims so per-kind concurrency limits hold across instances. */
export const JOB_CLAIM_LOCK = 7243006;
/** One instance runs lease recovery at a time. */
export const JOB_RECOVERY_LOCK = 7243007;
/** Daily retention purge (D-17). */
export const RETENTION_LOCK = 7243008;
/** First-start adoption of legacy artifacts. */
export const PROVENANCE_ADOPTION_LOCK = 7243009;
/** Scheduled auto-publish poll loop. */
export const SCHEDULE_PUBLISH_LOCK = 7243010;
/** Background external calendar sync loop. */
export const CALENDAR_SYNC_LOCK = 7243011;
