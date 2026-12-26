ALTER TABLE events ADD COLUMN dm_posted INTEGER NOT NULL DEFAULT 0;
CREATE INDEX dm_due ON events(room,dm_posted,seq) WHERE dm_posted>0 AND wire<>'';
CREATE INDEX dm_children ON events(room,target) WHERE kind='post' AND target<>'' AND wire<>'';
