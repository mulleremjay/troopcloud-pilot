-- Apply once to the production D1 database only after taking a D1 export.
-- Adds check-in and check-out timestamps used for attendance hours.
ALTER TABLE attendance ADD COLUMN checked_in_at TEXT;
ALTER TABLE attendance ADD COLUMN checked_out_at TEXT;
