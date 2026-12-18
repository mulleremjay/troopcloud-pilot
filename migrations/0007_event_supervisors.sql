-- The lead stays on events.supervisor_id. This table stores additional supervisors only.
CREATE TABLE IF NOT EXISTS event_supervisors (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (event_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_event_supervisors_user ON event_supervisors(user_id, event_id);
