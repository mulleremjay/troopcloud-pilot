ALTER TABLE users ADD COLUMN region TEXT;
ALTER TABLE users ADD COLUMN has_transport INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN emergency_name TEXT;
ALTER TABLE users ADD COLUMN emergency_phone TEXT;
ALTER TABLE users ADD COLUMN event_experience TEXT;
ALTER TABLE users ADD COLUMN profile_completed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN terms_accepted_at TEXT;
