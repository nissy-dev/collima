-- Where a project's screenshots come from. A project's baselines would mix screenshots from two
-- environments if this changed, so it is set when the project is created and never updated.
ALTER TABLE projects ADD COLUMN capture TEXT NOT NULL DEFAULT 'storybook'
  CHECK (capture IN ('storybook', 'images'));

CREATE TRIGGER projects_keep_capture BEFORE UPDATE OF capture ON projects
WHEN NEW.capture IS NOT OLD.capture
BEGIN
  SELECT RAISE(ABORT, 'A project''s capture kind cannot change');
END;
