-- Apply only after a remote D1 export. This is the baseline for the schema
-- previously created by request-time Worker code. It intentionally uses idempotent
-- CREATE statements for the known live schema and never seeds sample event data.
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,surname TEXT NOT NULL,mobile TEXT NOT NULL,email TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,password_salt TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'staff' CHECK(role IN ('staff','supervisor')),status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','disabled')),tier INTEGER NOT NULL DEFAULT 1 CHECK(tier BETWEEN 1 AND 3),region TEXT,has_transport INTEGER,emergency_name TEXT,emergency_phone TEXT,event_experience TEXT,profile_completed INTEGER NOT NULL DEFAULT 0,terms_accepted_at TEXT,photo_key TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires_at TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,venue TEXT NOT NULL,starts_at TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed','completed','cancelled')),created_by INTEGER REFERENCES users(id),supervisor_id INTEGER REFERENCES users(id),city TEXT,map_location TEXT,call_time TEXT,event_notes TEXT,image_key TEXT,checkin_lat REAL,checkin_lng REAL,checkin_radius_m INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS event_roles (id INTEGER PRIMARY KEY AUTOINCREMENT,event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,title TEXT NOT NULL,tier INTEGER NOT NULL CHECK(tier BETWEEN 1 AND 3),capacity INTEGER NOT NULL CHECK(capacity > 0));
CREATE TABLE IF NOT EXISTS shift_assignments (id INTEGER PRIMARY KEY AUTOINCREMENT,event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,role_id INTEGER NOT NULL REFERENCES event_roles(id),user_id INTEGER NOT NULL REFERENCES users(id),status TEXT NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','confirmed','declined','cancelled')),cancel_reason TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(event_id,user_id));
CREATE TABLE IF NOT EXISTS event_messages (id INTEGER PRIMARY KEY AUTOINCREMENT,event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,user_id INTEGER NOT NULL REFERENCES users(id),body TEXT NOT NULL CHECK(length(body) <= 1000),image_key TEXT,image_content_type TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS peer_feedback (id INTEGER PRIMARY KEY AUTOINCREMENT,event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,from_user_id INTEGER NOT NULL REFERENCES users(id),to_user_id INTEGER NOT NULL REFERENCES users(id),kind TEXT NOT NULL CHECK(kind IN ('trooper','needs_support')),created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(event_id,from_user_id,to_user_id));
CREATE TABLE IF NOT EXISTS supervisor_ratings (id INTEGER PRIMARY KEY AUTOINCREMENT,event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,supervisor_id INTEGER NOT NULL REFERENCES users(id),staff_user_id INTEGER NOT NULL REFERENCES users(id),attendance INTEGER NOT NULL CHECK(attendance BETWEEN 1 AND 5),readiness INTEGER NOT NULL CHECK(readiness BETWEEN 1 AND 5),service INTEGER NOT NULL CHECK(service BETWEEN 1 AND 5),note TEXT CHECK(length(note) <= 1000),created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(event_id,staff_user_id));
CREATE TABLE IF NOT EXISTS notification_log (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER REFERENCES users(id),channel TEXT NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'queued',created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
-- Operational tables are included here so a new D1 database is complete before the first request.
CREATE TABLE IF NOT EXISTS staff_availability (user_id INTEGER NOT NULL,day_of_week INTEGER NOT NULL,available INTEGER NOT NULL DEFAULT 1,note TEXT,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(user_id,day_of_week));
CREATE TABLE IF NOT EXISTS attendance (event_id INTEGER NOT NULL,user_id INTEGER NOT NULL,status TEXT NOT NULL,note TEXT,recorded_by INTEGER NOT NULL,recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,checked_in_at TEXT,checked_out_at TEXT,PRIMARY KEY(event_id,user_id));
CREATE TABLE IF NOT EXISTS assignment_waitlist (assignment_id INTEGER PRIMARY KEY,event_id INTEGER NOT NULL,role_id INTEGER NOT NULL,user_id INTEGER NOT NULL,added_by INTEGER NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS password_resets (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,token_hash TEXT NOT NULL UNIQUE,expires_at TEXT NOT NULL,used_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS owner_access (user_id INTEGER PRIMARY KEY,role TEXT NOT NULL DEFAULT 'co_owner',granted_by INTEGER NOT NULL,granted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS finance_document_access (user_id INTEGER PRIMARY KEY,granted_by INTEGER NOT NULL,granted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS owner_access_codes (id INTEGER PRIMARY KEY AUTOINCREMENT,candidate_user_id INTEGER NOT NULL,code_hash TEXT NOT NULL,created_by INTEGER NOT NULL,expires_at TEXT NOT NULL,used_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS emergency_recovery_codes (id INTEGER PRIMARY KEY AUTOINCREMENT,code_hash TEXT NOT NULL UNIQUE,created_by INTEGER NOT NULL,used_by INTEGER,used_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT,actor_user_id INTEGER,action TEXT NOT NULL,target_type TEXT,target_id INTEGER,detail TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS staff_documents (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,kind TEXT NOT NULL,object_key TEXT NOT NULL UNIQUE,original_name TEXT NOT NULL,content_type TEXT NOT NULL,size_bytes INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'stored',uploaded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,downloaded_at TEXT,downloaded_by INTEGER,deleted_at TEXT,download_claimed_at TEXT,privacy_acknowledged_at TEXT,download_reason TEXT);
CREATE TABLE IF NOT EXISTS registration_otps (email TEXT PRIMARY KEY,code_hash TEXT NOT NULL,expires_at TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,verified_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS supervisor_feedback (event_id INTEGER NOT NULL,from_user_id INTEGER NOT NULL,supervisor_user_id INTEGER NOT NULL,rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),note TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(event_id,from_user_id));
CREATE TABLE IF NOT EXISTS event_chat_presence (event_id INTEGER NOT NULL,user_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'available',break_until TEXT,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(event_id,user_id));
CREATE TABLE IF NOT EXISTS event_message_reactions (message_id INTEGER NOT NULL,user_id INTEGER NOT NULL,emoji TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(message_id,user_id,emoji));
CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY,window INTEGER NOT NULL,hits INTEGER NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS event_creation_requests (user_id INTEGER NOT NULL,request_key TEXT NOT NULL,event_id INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(user_id,request_key));
CREATE TABLE IF NOT EXISTS event_reminders (event_id INTEGER NOT NULL,user_id INTEGER NOT NULL,kind TEXT NOT NULL,sent_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(event_id,user_id,kind));
CREATE INDEX IF NOT EXISTS idx_event_messages_event_created ON event_messages(event_id,created_at);
CREATE INDEX IF NOT EXISTS idx_chat_presence_event ON event_chat_presence(event_id,user_id);


CREATE TABLE IF NOT EXISTS event_action_locks (event_id INTEGER NOT NULL,action TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY (event_id, action));
CREATE TABLE IF NOT EXISTS push_subscriptions (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,endpoint TEXT NOT NULL UNIQUE,p256dh TEXT NOT NULL,auth TEXT NOT NULL,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS push_preferences (user_id INTEGER PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);

-- Correct historical drift: Worker-created preferences defaulted to 0 while schema.sql said 1.
PRAGMA foreign_keys = OFF;
CREATE TABLE push_preferences_new (
  user_id INTEGER PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO push_preferences_new (user_id,enabled,updated_at)
SELECT user_id,enabled,updated_at FROM push_preferences;
DROP TABLE push_preferences;
ALTER TABLE push_preferences_new RENAME TO push_preferences;
PRAGMA foreign_keys = ON;

-- Query indexes for roster, session, notification, attendance and event paths.
CREATE INDEX IF NOT EXISTS idx_shift_assignments_role_status ON shift_assignments(role_id,status);
CREATE INDEX IF NOT EXISTS idx_shift_assignments_user_status ON shift_assignments(user_id,status);
CREATE INDEX IF NOT EXISTS idx_shift_assignments_event_status ON shift_assignments(event_id,status);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_notification_log_user_id ON notification_log(user_id,id);
CREATE INDEX IF NOT EXISTS idx_attendance_user ON attendance(user_id);
CREATE INDEX IF NOT EXISTS idx_event_roles_event ON event_roles(event_id);
CREATE INDEX IF NOT EXISTS idx_events_status_starts ON events(status,starts_at);
CREATE INDEX IF NOT EXISTS idx_events_supervisor ON events(supervisor_id);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);
