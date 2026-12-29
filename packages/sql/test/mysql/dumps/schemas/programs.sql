-- Scripted schema for the `programs` mysqldump fixture: procedures, functions
-- and events (the sections the parser refuses until M10), with a table and a
-- trigger. Every event is ON COMPLETION PRESERVE DISABLE and scheduled in
-- 2100, so the event scheduler never runs or drops one before the dump.
CREATE TABLE item (id INT PRIMARY KEY, qty INT NOT NULL DEFAULT 0);
INSERT INTO item VALUES (1, 5), (2, 0);

CREATE TRIGGER item_qty BEFORE INSERT ON item FOR EACH ROW SET NEW.qty = GREATEST(NEW.qty, 0);

DELIMITER //
CREATE PROCEDURE restock(IN which INT, IN amount INT)
  COMMENT 'adds stock; never negative'
BEGIN
  DECLARE current INT;
  SELECT qty INTO current FROM item WHERE id = which;
  UPDATE item SET qty = current + GREATEST(amount, 0) WHERE id = which;
END //

CREATE FUNCTION in_stock(which INT) RETURNS INT
  READS SQL DATA
  DETERMINISTIC
RETURN (SELECT qty FROM item WHERE id = which) //

CREATE PROCEDURE noop() SELECT 1 //
DELIMITER ;

CREATE EVENT nightly ON SCHEDULE EVERY 1 DAY STARTS '2100-01-01 00:00:00'
  ON COMPLETION PRESERVE DISABLE COMMENT 'reset; nightly'
  DO UPDATE item SET qty = 0 WHERE qty < 0;
CREATE EVENT once ON SCHEDULE AT '2100-06-01 00:00:00' ON COMPLETION PRESERVE DISABLE DO DELETE FROM item WHERE id < 0;
