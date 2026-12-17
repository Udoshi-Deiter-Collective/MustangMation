-- destructive-ok: adds a guard that refuses TRUNCATE on the audit trail; nothing is dropped or deleted.
-- 0004_audit_no_truncate (forward-only, additive). Row-level triggers do not fire on TRUNCATE, so 0003's append-only
-- trigger left the owner able to empty studio.audit_events in one statement. A statement-level trigger closes that
-- gap; the runtime role already lacks the TRUNCATE privilege (D-20, IN-A01).
create trigger audit_events_no_truncate before truncate on studio.audit_events
  for each statement execute function studio.audit_events_append_only();
