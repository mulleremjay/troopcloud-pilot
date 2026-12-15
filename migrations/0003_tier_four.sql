-- 0003: Tier 4 (Box Office Lead) for staff and event roles.
-- SQLite cannot change an existing CHECK constraint, so users and event_roles are rebuilt.
-- Order matters on D1 (foreign keys on, checks deferred):
--   * rows are copied aside, the old table is dropped, the new table is created under the
--     SAME name, then rows are reloaded, so deferred foreign-key checks resolve at commit;
--   * DROP TABLE users fires ON DELETE CASCADE on sessions, user_mfa and mfa_recovery_codes,
--     so those rows are copied aside too and restored.
-- Take a D1 export (D1 maintenance workflow: backup) before applying.
PRAGMA defer_foreign_keys = true;

CREATE TABLE tier4_copy_users AS SELECT * FROM users;
CREATE TABLE tier4_copy_sessions AS SELECT * FROM sessions;
CREATE TABLE tier4_copy_user_mfa AS SELECT * FROM user_mfa;
CREATE TABLE tier4_copy_mfa_recovery_codes AS SELECT * FROM mfa_recovery_codes;
CREATE TABLE tier4_copy_event_roles AS SELECT * FROM event_roles;

DROP TABLE users;
CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,surname TEXT NOT NULL,mobile TEXT NOT NULL,email TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,password_salt TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'staff' CHECK(role IN ('staff','supervisor')),status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','disabled')),tier INTEGER NOT NULL DEFAULT 1 CHECK(tier BETWEEN 1 AND 4),region TEXT,has_transport INTEGER,emergency_name TEXT,emergency_phone TEXT,event_experience TEXT,profile_completed INTEGER NOT NULL DEFAULT 0,terms_accepted_at TEXT,photo_key TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
INSERT INTO users (id,name,surname,mobile,email,password_hash,password_salt,role,status,tier,region,has_transport,emergency_name,emergency_phone,event_experience,profile_completed,terms_accepted_at,photo_key,created_at)
SELECT id,name,surname,mobile,email,password_hash,password_salt,role,status,tier,region,has_transport,emergency_name,emergency_phone,event_experience,profile_completed,terms_accepted_at,photo_key,created_at FROM tier4_copy_users;

INSERT INTO sessions SELECT * FROM tier4_copy_sessions WHERE token NOT IN (SELECT token FROM sessions);
INSERT INTO user_mfa SELECT * FROM tier4_copy_user_mfa WHERE user_id NOT IN (SELECT user_id FROM user_mfa);
INSERT INTO mfa_recovery_codes SELECT * FROM tier4_copy_mfa_recovery_codes WHERE id NOT IN (SELECT id FROM mfa_recovery_codes);

DROP TABLE event_roles;
CREATE TABLE event_roles (id INTEGER PRIMARY KEY AUTOINCREMENT,event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,title TEXT NOT NULL,tier INTEGER NOT NULL CHECK(tier BETWEEN 1 AND 4),capacity INTEGER NOT NULL CHECK(capacity > 0));
INSERT INTO event_roles (id,event_id,title,tier,capacity) SELECT id,event_id,title,tier,capacity FROM tier4_copy_event_roles;
CREATE INDEX IF NOT EXISTS idx_event_roles_event ON event_roles(event_id);

DROP TABLE tier4_copy_users;
DROP TABLE tier4_copy_sessions;
DROP TABLE tier4_copy_user_mfa;
DROP TABLE tier4_copy_mfa_recovery_codes;
DROP TABLE tier4_copy_event_roles;
