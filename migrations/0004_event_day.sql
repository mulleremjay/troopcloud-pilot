ALTER TABLE events ADD COLUMN ends_at TEXT;
ALTER TABLE shift_assignments ADD COLUMN cancelled_at TEXT;
ALTER TABLE shift_assignments ADD COLUMN late_cancel INTEGER NOT NULL DEFAULT 0;
