-- Views, triggers, partial and expression indexes, generated columns, STRICT
-- and WITHOUT ROWID tables, for the dump fixtures.
CREATE TABLE accounts (id INTEGER PRIMARY KEY, owner TEXT NOT NULL COLLATE NOCASE, balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0), cents INTEGER GENERATED ALWAYS AS (balance * 100) STORED, label TEXT AS (upper(owner)) VIRTUAL) STRICT;
CREATE TABLE ledger (account INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, at TEXT NOT NULL, amount INTEGER NOT NULL, note TEXT, PRIMARY KEY (account, at)) WITHOUT ROWID;
CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, what TEXT, at TEXT DEFAULT (datetime('now')));
CREATE INDEX ledger_big ON ledger (amount) WHERE amount > 1000;
CREATE INDEX accounts_lower_owner ON accounts (lower(owner) COLLATE NOCASE DESC);
CREATE UNIQUE INDEX accounts_owner ON accounts (owner);
CREATE VIEW balances AS SELECT a.owner, sum(l.amount) AS total FROM accounts AS a JOIN ledger AS l ON l.account = a.id GROUP BY a.owner;
CREATE VIEW recent (who, amount) AS WITH r AS (SELECT * FROM ledger ORDER BY at DESC LIMIT 10) SELECT account, amount FROM r;
CREATE TRIGGER ledger_insert AFTER INSERT ON ledger
BEGIN
  UPDATE accounts SET balance = balance + new.amount WHERE id = new.account;
  INSERT INTO audit (what, at) VALUES ('insert; ' || new.note, new.at);
  SELECT CASE WHEN new.amount < 0 THEN RAISE(ABORT, 'negative') END;
END;
CREATE TRIGGER IF NOT EXISTS accounts_delete BEFORE DELETE ON accounts FOR EACH ROW WHEN old.balance <> 0
BEGIN
  DELETE FROM ledger WHERE account = old.id;
  INSERT INTO audit (what, at) SELECT 'end ' || old.owner, 'deleted';
END;
CREATE TRIGGER balances_instead INSTEAD OF UPDATE OF total ON balances BEGIN SELECT 1; END;

INSERT INTO accounts (id, owner, balance) VALUES (1, 'ada', 10), (2, 'bob', 0);
INSERT INTO ledger (account, at, amount, note) VALUES (1, '2026-12-01', 5000, 'pay'), (1, '2026-12-02', 20, NULL);
INSERT INTO audit (what, at) VALUES ('setup', '2026-12-29 00:00:00');
