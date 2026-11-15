-- Bytes actually received for a build, so that MAX_BUILD_MB holds whatever sizes the client declared.
ALTER TABLE builds ADD COLUMN uploaded_bytes INTEGER NOT NULL DEFAULT 0;
