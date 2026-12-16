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
