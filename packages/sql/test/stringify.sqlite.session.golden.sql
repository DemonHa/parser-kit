-- pragma foreign_keys
PRAGMA foreign_keys;

-- pragma main.'table_info'(t)
PRAGMA main.'table_info'(t);

-- pragma x = 'a''b'
PRAGMA x = 'a''b';

-- pragma x(on)
PRAGMA x(on);

-- begin
BEGIN;

-- begin transaction deferred
BEGIN TRANSACTION deferred;

-- end
END;

-- commit transaction tx
COMMIT TRANSACTION tx;

-- rollback to s
ROLLBACK TO s;

-- savepoint savepoint
SAVEPOINT savepoint;

-- release savepoint savepoint
RELEASE SAVEPOINT savepoint;

-- release "savepoint"
RELEASE "savepoint";

-- attach (database) as x
ATTACH (database) AS x;

-- attach (database || 'f') as x
ATTACH (database || 'f') AS x;

-- detach database aux
DETACH DATABASE aux;

-- detach (database)
DETACH (database);

-- vacuum
VACUUM;

-- vacuum main into 'f'
VACUUM main INTO 'f';

-- analyze
ANALYZE;

-- analyze "main".[t]
ANALYZE "main".[t];

-- reindex nocase
REINDEX nocase;

-- explain query plan begin
EXPLAIN QUERY PLAN BEGIN;

-- explain create table z(a)
EXPLAIN CREATE TABLE z (a);

-- pragma main.user_version = -7
PRAGMA main.user_version = -7;

-- pragma x == +0x10
PRAGMA x == +0x10;

-- pragma "user_version" = "13"
PRAGMA "user_version" = "13";

-- begin immediate transaction tx
BEGIN IMMEDIATE TRANSACTION tx;

-- rollback transaction tx to savepoint s
ROLLBACK TRANSACTION tx TO SAVEPOINT s;

-- release [a]
RELEASE [a];

-- attach database 'f' || 'g' as x key 'k'
ATTACH DATABASE 'f' || 'g' AS x KEY 'k';

-- explain pragma table_info(t)
EXPLAIN PRAGMA table_info(t);
