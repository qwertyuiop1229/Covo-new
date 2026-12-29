CREATE TABLE IF NOT EXISTS team_cleanup(tag TEXT PRIMARY KEY, expires INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS team_detail(
 server TEXT,id TEXT,position INTEGER NOT NULL,hoist INTEGER NOT NULL,moderate INTEGER NOT NULL,
 PRIMARY KEY(server,id),FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE
) WITHOUT ROWID;
DROP VIEW IF EXISTS team_access;
CREATE VIEW IF NOT EXISTS team_access AS
 SELECT c.server,c.id AS room,m.uid,r.epoch,
 CASE WHEN m.role IN ('out','ban') OR s.closed=1 OR child.closed=1 THEN 'out'
      WHEN m.role='owner' THEN 'owner'
      WHEN c.gate IS NULL THEN m.role
      WHEN a.uid IS NULL THEN 'out'
      WHEN t.writable=0 OR m.role='reader' THEN 'reader'
      WHEN EXISTS(SELECT 1 FROM team_detail d WHERE d.server=c.server AND d.id=c.gate AND d.moderate=1) THEN 'mod'
      ELSE m.role END AS role
 FROM team_channels c JOIN servers s ON s.id=c.server JOIN servers child ON child.id=c.id
 JOIN rooms r ON r.id=c.id JOIN members m ON m.room=c.server
 LEFT JOIN team_roles t ON t.server=c.server AND t.id=c.gate
 LEFT JOIN team_grants a ON a.server=c.server AND a.role=c.gate AND a.uid=m.uid;
