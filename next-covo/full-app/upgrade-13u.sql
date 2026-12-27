CREATE TABLE IF NOT EXISTS next_joined(
 uid TEXT PRIMARY KEY REFERENCES users ON DELETE CASCADE, joinedAt INTEGER NOT NULL CHECK(joinedAt>0)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS guild_administrator(
 server TEXT,id TEXT,PRIMARY KEY(server,id),
 FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE
) WITHOUT ROWID;

DROP VIEW IF EXISTS guild_active;
CREATE VIEW IF NOT EXISTS guild_active AS
 SELECT m.room,m.uid,
 CASE WHEN m.role IN ('mod','member') AND EXISTS(
  SELECT 1 FROM team_grants a JOIN guild_administrator x ON x.server=a.server AND x.id=a.role
  WHERE a.server=m.room AND a.uid=m.uid
 ) THEN 'owner' ELSE m.role END role,h.name,g.title,g.rev,g.accent,g.description
 FROM members m JOIN guilds g ON m.room=g.id JOIN servers s ON s.id=g.id AND s.closed=0
 JOIN handles h ON h.uid=m.uid JOIN users u ON u.uid=m.uid AND u.disabled=0
 JOIN devices d ON d.id=h.device AND d.uid=u.uid AND d.revoked=0
 WHERE m.role IN ('owner','mod','member','reader');

DROP VIEW IF EXISTS team_access;
CREATE VIEW IF NOT EXISTS team_access AS
 SELECT c.server,c.id AS room,m.uid,r.epoch,
 CASE WHEN m.role IN ('out','ban') OR s.closed=1 OR child.closed=1 THEN 'out'
      WHEN m.role='owner' OR (m.role IN ('mod','member') AND EXISTS(
       SELECT 1 FROM team_grants a JOIN guild_administrator x ON x.server=a.server AND x.id=a.role
       WHERE a.server=m.room AND a.uid=m.uid
      )) THEN 'owner'
      WHEN c.gate IS NULL THEN m.role
      WHEN a.uid IS NULL THEN 'out'
      WHEN t.writable=0 OR m.role='reader' THEN 'reader'
      WHEN EXISTS(SELECT 1 FROM team_detail d WHERE d.server=c.server AND d.id=c.gate AND d.moderate=1) THEN 'mod'
      ELSE m.role END AS role
 FROM team_channels c JOIN servers s ON s.id=c.server JOIN servers child ON child.id=c.id
 JOIN rooms r ON r.id=c.id JOIN members m ON m.room=c.server
 LEFT JOIN team_roles t ON t.server=c.server AND t.id=c.gate
 LEFT JOIN team_grants a ON a.server=c.server AND a.role=c.gate AND a.uid=m.uid;

DROP VIEW IF EXISTS art_rights;
CREATE VIEW IF NOT EXISTS art_rights AS
 SELECT m.room,m.uid,CASE WHEN m.role='reader' OR t.until>unixepoch() THEN 0 WHEN m.role IN ('owner','mod') OR EXISTS(SELECT 1 FROM guild_active a WHERE a.room=m.room AND a.uid=m.uid AND a.role='owner') THEN 3 ELSE
 coalesce((SELECT max(x.createArt)+2*max(x.manageArt) FROM team_grants g JOIN team_art x ON x.server=g.server AND x.id=g.role WHERE g.server=m.room AND g.uid=m.uid),0) END rights
 FROM members m LEFT JOIN team_timeout t ON t.server=m.room AND t.uid=m.uid WHERE m.role NOT IN ('ban','out');
