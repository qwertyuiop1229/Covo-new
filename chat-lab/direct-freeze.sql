DROP TRIGGER lost_device;
CREATE TRIGGER lost_device AFTER UPDATE OF revoked ON devices WHEN NEW.revoked=1 BEGIN
 UPDATE rooms SET frozen=1 WHERE id IN (SELECT room FROM links WHERE device=NEW.id)
 OR id IN (SELECT room FROM members WHERE uid=NEW.uid AND EXISTS(SELECT 1 FROM handles WHERE device=NEW.id));
END;
