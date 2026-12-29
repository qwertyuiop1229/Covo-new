CREATE TABLE IF NOT EXISTS next_thread_upgrade(id TEXT PRIMARY KEY REFERENCES team_channels(id) ON DELETE CASCADE,parent TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE);
INSERT INTO next_thread_upgrade SELECT id,parent FROM next_threads;
DROP TABLE next_threads;
ALTER TABLE next_thread_upgrade RENAME TO next_threads;
CREATE INDEX thread_parent ON next_threads(parent);
