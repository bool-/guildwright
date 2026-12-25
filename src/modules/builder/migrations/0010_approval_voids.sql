-- HOW MANY APPROVALS OF THIS REQUEST WERE FOUND VOID, counted apart from its retries.
--
-- WHY A NEW FILE AND NOT AN EDIT TO 0009: `planMigrations` recomputes the checksum of every
-- applied file at boot and REFUSES TO START if one changed. New columns go in a new numbered file.
--
-- Every object here is still named m_builder_*; boot asserts that.

-- The build job sends a request back for approval when whoever approved it may no longer do that.
-- That is not a retry, so it must not use up `maxRetries`. But the next approval queues a new job
-- while the old one may still be finishing, and one live job per key is allowed, so the count is
-- the fourth part of the job dedupe key (`buildDedupeKey`).
ALTER TABLE m_builder_requests ADD COLUMN approval_voids INTEGER NOT NULL DEFAULT 0;
