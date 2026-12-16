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
