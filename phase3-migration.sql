PRAGMA foreign_keys = OFF;
CREATE TABLE shift_assignments_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  role_id INTEGER NOT NULL REFERENCES event_roles(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','confirmed','declined','cancelled')),
  cancel_reason TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(event_id,user_id)
);
INSERT INTO shift_assignments_new (id,event_id,role_id,user_id,status,cancel_reason,created_at)
SELECT id,event_id,role_id,user_id,status,cancel_reason,created_at FROM shift_assignments;
DROP TABLE shift_assignments;
ALTER TABLE shift_assignments_new RENAME TO shift_assignments;
PRAGMA foreign_keys = ON;
