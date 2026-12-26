DROP TRIGGER lost_device;
DROP TRIGGER device_limit;
CREATE TRIGGER device_limit BEFORE INSERT ON devices WHEN NEW.revoked=0 BEGIN
 SELECT RAISE(ABORT,'device limit') WHERE (SELECT count(*) FROM devices WHERE uid=NEW.uid AND revoked=0 AND id<>NEW.id)>=6;
END;
ALTER TABLE links RENAME TO two_links;
CREATE TABLE links(room TEXT REFERENCES rooms, uid TEXT REFERENCES users, device TEXT REFERENCES devices, pack TEXT, joined INTEGER, PRIMARY KEY(room,uid,device));
INSERT INTO links SELECT * FROM two_links;
DROP TABLE two_links;
CREATE TRIGGER lost_device AFTER UPDATE OF revoked ON devices WHEN NEW.revoked=1 BEGIN
 UPDATE rooms SET frozen=1 WHERE id IN (SELECT room FROM links WHERE device=NEW.id)
 OR id IN (SELECT room FROM members WHERE uid=NEW.uid AND EXISTS(SELECT 1 FROM handles WHERE device=NEW.id));
END;
