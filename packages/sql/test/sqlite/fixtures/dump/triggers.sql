PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE accounts (id INTEGER PRIMARY KEY, owner TEXT NOT NULL COLLATE NOCASE, balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0), cents INTEGER GENERATED ALWAYS AS (balance * 100) STORED, label TEXT AS (upper(owner)) VIRTUAL) STRICT;
INSERT INTO accounts VALUES(1,'ada',5030);
INSERT INTO accounts VALUES(2,'bob',0);
CREATE TABLE ledger (account INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, at TEXT NOT NULL, amount INTEGER NOT NULL, note TEXT, PRIMARY KEY (account, at)) WITHOUT ROWID;
INSERT INTO ledger VALUES(1,'2026-12-01',5000,'pay');
INSERT INTO ledger VALUES(1,'2026-12-02',20,NULL);
CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, what TEXT, at TEXT DEFAULT (datetime('now')));
INSERT INTO audit VALUES(1,'insert; pay','2026-12-01');
INSERT INTO audit VALUES(2,NULL,'2026-12-02');
INSERT INTO audit VALUES(3,'setup','2026-12-29 00:00:00');
PRAGMA writable_schema=ON;
CREATE TABLE IF NOT EXISTS sqlite_sequence(name,seq);
DELETE FROM sqlite_sequence;
INSERT INTO sqlite_sequence VALUES('audit',3);
CREATE VIEW balances AS SELECT a.owner, sum(l.amount) AS total FROM accounts AS a JOIN ledger AS l ON l.account = a.id GROUP BY a.owner;
CREATE VIEW recent (who, amount) AS WITH r AS (SELECT * FROM ledger ORDER BY at DESC LIMIT 10) SELECT account, amount FROM r;
CREATE TRIGGER ledger_insert AFTER INSERT ON ledger
BEGIN
  UPDATE accounts SET balance = balance + new.amount WHERE id = new.account;
  INSERT INTO audit (what, at) VALUES ('insert; ' || new.note, new.at);
  SELECT CASE WHEN new.amount < 0 THEN RAISE(ABORT, 'negative') END;
END;
CREATE TRIGGER accounts_delete BEFORE DELETE ON accounts FOR EACH ROW WHEN old.balance <> 0
BEGIN
  DELETE FROM ledger WHERE account = old.id;
  INSERT INTO audit (what, at) SELECT 'end ' || old.owner, 'deleted';
END;
CREATE TRIGGER balances_instead INSTEAD OF UPDATE OF total ON balances BEGIN SELECT 1; END;
CREATE INDEX ledger_big ON ledger (amount) WHERE amount > 1000;
CREATE INDEX accounts_lower_owner ON accounts (lower(owner) COLLATE NOCASE DESC);
CREATE UNIQUE INDEX accounts_owner ON accounts (owner);
PRAGMA writable_schema=OFF;
COMMIT;
