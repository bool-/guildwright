-- MODEL CHOICE: the requester picks which Claude model builds their request.
--
-- WHY A NEW FILE AND NOT AN EDIT TO 0007: `planMigrations` recomputes the checksum of every
-- applied file at boot and REFUSES TO START if one changed. New columns go in a new numbered file.
--
-- Every object here is still named m_builder_*; boot asserts that.

-- The FAMILY ('sonnet', 'opus', 'haiku'), never the full model id: src/core/models.ts maps it to an
-- id at dispatch, so a version bump does not strand rows filed before it. Written once, when the
-- request is filed. Null: filed before this column existed, which builds on the default.
ALTER TABLE m_builder_requests ADD COLUMN model TEXT;
