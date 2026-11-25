-- The capture link is signed with this key. It is set when a build starts capturing and forgotten
-- when the build leaves 'capturing' by any path, so a capture link works only during its capture.
ALTER TABLE builds ADD COLUMN capture_key TEXT;

CREATE TRIGGER builds_forget_capture_key AFTER UPDATE OF status ON builds
WHEN NEW.status != 'capturing' AND NEW.capture_key IS NOT NULL
BEGIN
  UPDATE builds SET capture_key = NULL WHERE id = NEW.id;
END;
