-- WHO APPROVED IT, on the row the dispatch pass reads.
--
-- WHY A NEW FILE AND NOT AN EDIT TO 0008: `planMigrations` recomputes the checksum of every
-- applied file at boot and REFUSES TO START if one changed. New columns go in a new numbered file.
--
-- Every object here is still named m_builder_*; boot asserts that.

-- The Discord user id behind `approval_id`, written in the same UPDATE. The build job checks, just
-- before it spends, that this person may STILL approve builds in the row's server. Null: nobody has
-- approved it, or it was approved before this column existed - the job then has only its payload to
-- go on, and a build whose approver it cannot name goes back for approval.
ALTER TABLE m_builder_requests ADD COLUMN approver_id TEXT;
