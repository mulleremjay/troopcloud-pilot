ALTER TABLE events ADD COLUMN supervisor_id INTEGER REFERENCES users(id);
