-- Adds completion tracking to notes. NULL means the note is active; existing notes stay active.
-- Safe to run more than once. Run as the owner of schema kb before deploying code that uses it,
-- because the app's service principal doesn't own kb and can't ALTER its tables.
-- The app also runs this at startup when the starting role owns kb.

ALTER TABLE kb.notes ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
