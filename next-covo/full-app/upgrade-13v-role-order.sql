CREATE TABLE IF NOT EXISTS member_role_order(
 server TEXT, uid TEXT, ordering TEXT NOT NULL, PRIMARY KEY(server,uid),
 FOREIGN KEY(server,uid) REFERENCES members(room,uid) ON DELETE CASCADE
) WITHOUT ROWID;
DROP TRIGGER IF EXISTS team_remove;
CREATE TRIGGER IF NOT EXISTS team_remove AFTER UPDATE OF role ON members
 WHEN NEW.room LIKE 'srv/%' AND NEW.role IN ('out','ban') BEGIN
 DELETE FROM team_grants WHERE server=NEW.room AND uid=NEW.uid;
 DELETE FROM member_role_order WHERE server=NEW.room AND uid=NEW.uid;
END;
