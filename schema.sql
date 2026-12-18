PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,surname TEXT NOT NULL,mobile TEXT NOT NULL,email TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,password_salt TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'staff' CHECK(role IN ('staff','supervisor')),status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','disabled')),tier INTEGER NOT NULL DEFAULT 1 CHECK(tier BETWEEN 1 AND 4),region TEXT,has_transport INTEGER,emergency_name TEXT,emergency_phone TEXT,event_experience TEXT,profile_completed INTEGER NOT NULL DEFAULT 0,terms_accepted_at TEXT,photo_key TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires_at TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,venue TEXT NOT NULL,starts_at TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed','completed','cancelled')),created_by INTEGER REFERENCES users(id),supervisor_id INTEGER REFERENCES users(id),city TEXT,map_location TEXT,call_time TEXT,event_notes TEXT,image_key TEXT,checkin_lat REAL,checkin_lng REAL,checkin_radius_m INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,ends_at TEXT);
CREATE TABLE IF NOT EXISTS event_roles (id INTEGER PRIMARY KEY AUTOINCREMENT,event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,title TEXT NOT NULL,tier INTEGER NOT NULL CHECK(tier BETWEEN 1 AND 4),capacity INTEGER NOT NULL CHECK(capacity > 0));
CREATE TABLE IF NOT EXISTS shift_assignments (id INTEGER PRIMARY KEY AUTOINCREMENT,event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,role_id INTEGER NOT NULL REFERENCES event_roles(id),user_id INTEGER NOT NULL REFERENCES users(id),status TEXT NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','confirmed','declined','cancelled')),cancel_reason TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,cancelled_at TEXT,late_cancel INTEGER NOT NULL DEFAULT 0,UNIQUE(event_id,user_id));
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
INSERT OR IGNORE INTO events (id,title,venue,starts_at,status) VALUES (1,'The City Sings','The Lyric Theatre','2026-11-08T20:00:00+02:00','open'),(2,'Stormers v Lions','Cape Town Stadium','2026-11-15T16:00:00+02:00','open'),(3,'Vinyl & Velvet','The Foundry','2026-11-21T21:00:00+02:00','open'),(4,'Laugh After Dark','The Comedy Loft','2026-10-01T20:30:00+02:00','completed');
INSERT OR IGNORE INTO event_roles (id,event_id,title,tier,capacity) VALUES (1,1,'Front of House',2,4),(2,1,'Guest Services',1,4),(3,2,'Guest Services',1,8),(4,2,'Box Office Lead',3,2),(5,3,'Box Office Lead',3,2),(6,3,'Front of House',2,3),(7,4,'Guest Services',1,4);


CREATE TABLE IF NOT EXISTS event_action_locks (event_id INTEGER NOT NULL,action TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY (event_id, action));
CREATE TABLE IF NOT EXISTS push_subscriptions (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,endpoint TEXT NOT NULL UNIQUE,p256dh TEXT NOT NULL,auth TEXT NOT NULL,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS push_preferences (user_id INTEGER PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS user_mfa (user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,secret_ciphertext TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),enrolled_at TEXT,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS mfa_recovery_codes (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,code_hash TEXT NOT NULL,used_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(user_id,code_hash));
CREATE INDEX IF NOT EXISTS idx_mfa_recovery_codes_user ON mfa_recovery_codes(user_id,used_at);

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

CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
  reported_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK(category IN (
    'card_payments', 'printer_tickets', 'scanner_access', 'network', 'ticketing_pos',
    'cash_float', 'recorded_mistake', 'customer', 'safety', 'equipment', 'other'
  )),
  priority TEXT NOT NULL CHECK(priority IN ('critical', 'high', 'not_affecting', 'can_wait')),
  title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 3 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 2000),
  location TEXT NOT NULL DEFAULT '' CHECK(length(location) <= 120),
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'acknowledged', 'in_progress', 'resolved', 'cancelled')),
  assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
  acknowledged_at TEXT,
  acknowledged_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TEXT,
  resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  fixed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  fixed_by_text TEXT CHECK(length(fixed_by_text) <= 120),
  resolution TEXT CHECK(length(resolution) <= 2000),
  photo_key TEXT,
  photo_content_type TEXT CHECK(photo_content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  escalated_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS incident_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK(kind IN ('note', 'status', 'priority', 'assignment', 'resolution', 'reopen', 'escalation')),
  body TEXT NOT NULL CHECK(length(body) <= 2000),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_incidents_status_priority_created ON incidents(status, priority, created_at);
CREATE INDEX IF NOT EXISTS idx_incidents_event ON incidents(event_id);
CREATE INDEX IF NOT EXISTS idx_incidents_reporter ON incidents(reported_by);
CREATE INDEX IF NOT EXISTS idx_incident_updates_incident_id ON incident_updates(incident_id, id);

CREATE TABLE IF NOT EXISTS incident_escalation_deliveries (
  incident_id INTEGER PRIMARY KEY REFERENCES incidents(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','failed','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_attempt_at TEXT,
  lease_token TEXT,
  channel TEXT CHECK(channel IN ('push','email')),
  accepted_count INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_incident_escalation_delivery_due ON incident_escalation_deliveries(status,next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_staff_documents_retention ON staff_documents(status,uploaded_at,downloaded_at);
-- The lead stays on events.supervisor_id. This table stores additional supervisors only.
CREATE TABLE IF NOT EXISTS event_supervisors (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (event_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_event_supervisors_user ON event_supervisors(user_id, event_id);
