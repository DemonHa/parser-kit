-- Scripted schema for the `triggers` mysqldump fixture: triggers with
-- one-statement and compound bodies (comments, strings holding `;` and `*/`,
-- IF, CASE, loops and labels), FOLLOWS and PRECEDES, and a view.
CREATE TABLE account (
  id INT PRIMARY KEY AUTO_INCREMENT,
  balance DECIMAL(12,2) NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  touched INT NOT NULL DEFAULT 0
);
CREATE TABLE audit (id INT PRIMARY KEY AUTO_INCREMENT, account_id INT, what VARCHAR(200));

CREATE TRIGGER account_touch BEFORE UPDATE ON account FOR EACH ROW SET NEW.touched = OLD.touched + 1;

DELIMITER ;;
CREATE TRIGGER account_check BEFORE UPDATE ON account FOR EACH ROW PRECEDES account_touch
BEGIN
  -- no overdraft; a comment with a ; in it
  IF NEW.balance < 0 THEN
    SET NEW.status = 'overdrawn'; /* a block comment; with */
  ELSEIF NEW.balance > 1000000 THEN
    SET NEW.status = CASE WHEN NEW.balance > 9999999 THEN 'whale' ELSE 'large' END;
  ELSE
    SET NEW.status = 'open';
  END IF;
END ;;

CREATE TRIGGER account_audit AFTER UPDATE ON account FOR EACH ROW
body: BEGIN
  DECLARE i INT DEFAULT 0;
  counting: LOOP
    SET i = i + 1;
    IF i >= 2 THEN LEAVE counting; END IF;
  END LOOP counting;
  WHILE i > 0 DO SET i = i - 1; END WHILE;
  REPEAT SET i = i + 1; UNTIL i > 1 END REPEAT;
  INSERT INTO audit (account_id, what) VALUES (NEW.id, CONCAT('moved; ', OLD.balance, ' -> ', NEW.balance, ' */'));
END ;;

CREATE TRIGGER account_insert AFTER INSERT ON account FOR EACH ROW
BEGIN
  INSERT INTO audit (account_id, what) VALUES (NEW.id, 'opened "quoted" \'and\' `ticked`');
END ;;
DELIMITER ;

CREATE TRIGGER account_noted AFTER UPDATE ON account FOR EACH ROW FOLLOWS account_audit SET @noted = NEW.id;

INSERT INTO account (balance) VALUES (10), (20.5);
UPDATE account SET balance = -1 WHERE id = 1;

CREATE VIEW overdrawn AS SELECT id, balance FROM account WHERE status = 'overdrawn';
