-- The CLI sends one key per upload, so a create request sent again returns the same build.
ALTER TABLE builds ADD COLUMN upload_key TEXT;
CREATE UNIQUE INDEX builds_upload_key ON builds (project_id, upload_key);
