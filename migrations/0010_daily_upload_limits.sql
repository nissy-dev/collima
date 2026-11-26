-- What CI stored each day, so that UPLOAD_MB_PER_DAY and MAX_BUILDS_PER_DAY hold across builds.
ALTER TABLE usage ADD COLUMN uploaded_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage ADD COLUMN builds INTEGER NOT NULL DEFAULT 0;

-- When retention last marked this build's files as used; NULL means at its creation.
ALTER TABLE builds ADD COLUMN files_used_at INTEGER;
