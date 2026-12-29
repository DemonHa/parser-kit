-- The objects snapshot (oracle.test.ts, T8's objects check): flat queries over
-- the catalog views of the scratch database, each row tagged with what it
-- describes, ids replaced by names and the names the server makes up (a table
-- type's own table, system-named constraints) by their kind. The runner sorts
-- the rows, strips the run's suffix from server-wide names, and adds
-- catalog-snapshot.sql's rows for the tables CREATE SCHEMA's elements create.
-- `/*SCRATCH*/` is replaced with the run's scratch-name pattern (logins and
-- databases), so only this run's server-level rows are read.
SELECT 'schema', s.name, p.name
FROM sys.schemas AS s JOIN sys.database_principals AS p ON p.principal_id = s.principal_id
WHERE s.schema_id BETWEEN 5 AND 16383;

SELECT 'view', SCHEMA_NAME(v.schema_id), v.name, c.column_id, c.name, TYPE_NAME(c.user_type_id), c.max_length
FROM sys.views AS v JOIN sys.columns AS c ON c.object_id = v.object_id
WHERE v.is_ms_shipped = 0;

SELECT 'type', SCHEMA_NAME(t.schema_id), t.name, TYPE_NAME(t.system_type_id), t.max_length, t.precision, t.scale,
  t.collation_name, t.is_nullable, t.is_table_type, tt.is_memory_optimized
FROM sys.types AS t LEFT JOIN sys.table_types AS tt ON tt.user_type_id = t.user_type_id
WHERE t.is_user_defined = 1;

SELECT 'type column', tt.name, c.column_id, c.name, TYPE_NAME(c.user_type_id), c.max_length, c.precision, c.scale,
  c.collation_name, c.is_nullable, c.is_rowguidcol, c.is_identity, c.is_masked, c.generated_always_type_desc,
  CAST(i.seed_value AS nvarchar(40)), CAST(i.increment_value AS nvarchar(40)), cc.definition, cc.is_persisted,
  m.masking_function, d.definition
FROM sys.table_types AS tt
JOIN sys.columns AS c ON c.object_id = tt.type_table_object_id
LEFT JOIN sys.identity_columns AS i ON i.object_id = c.object_id AND i.column_id = c.column_id
LEFT JOIN sys.computed_columns AS cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
LEFT JOIN sys.masked_columns AS m ON m.object_id = c.object_id AND m.column_id = c.column_id
LEFT JOIN sys.default_constraints AS d ON d.parent_object_id = c.object_id AND d.parent_column_id = c.column_id;

SELECT 'type index', tt.name, CASE WHEN i.is_primary_key = 1 OR i.is_unique_constraint = 1 THEN i.type_desc COLLATE DATABASE_DEFAULT
  ELSE i.name COLLATE DATABASE_DEFAULT END,
  i.type_desc, i.is_unique, i.is_primary_key, i.is_unique_constraint, i.ignore_dup_key, i.has_filter,
  i.filter_definition, h.bucket_count, ic.key_ordinal, COL_NAME(ic.object_id, ic.column_id), ic.is_descending_key,
  ic.is_included_column
FROM sys.table_types AS tt
JOIN sys.indexes AS i ON i.object_id = tt.type_table_object_id
LEFT JOIN sys.hash_indexes AS h ON h.object_id = i.object_id AND h.index_id = i.index_id
LEFT JOIN sys.index_columns AS ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
WHERE i.type > 0;

SELECT 'type check', tt.name, ck.definition, COL_NAME(ck.parent_object_id, ck.parent_column_id)
FROM sys.table_types AS tt JOIN sys.check_constraints AS ck ON ck.parent_object_id = tt.type_table_object_id;

SELECT 'sequence', SCHEMA_NAME(s.schema_id), s.name, TYPE_NAME(s.user_type_id), s.precision, s.scale,
  CAST(s.start_value AS nvarchar(60)), CAST(s.increment AS nvarchar(60)), CAST(s.minimum_value AS nvarchar(60)),
  CAST(s.maximum_value AS nvarchar(60)), s.is_cycling, s.is_cached, s.cache_size, CAST(s.current_value AS nvarchar(60))
FROM sys.sequences AS s;

SELECT 'synonym', SCHEMA_NAME(s.schema_id), s.name, s.base_object_name
FROM sys.synonyms AS s;

SELECT 'principal', p.name, p.type_desc, p.default_schema_name, p.authentication_type_desc, o.name, l.name,
  p.default_language_name, p.allow_encrypted_value_modifications
FROM sys.database_principals AS p
LEFT JOIN sys.database_principals AS o ON o.principal_id = p.owning_principal_id
LEFT JOIN sys.server_principals AS l ON l.sid = p.sid
WHERE p.principal_id > 4 AND p.is_fixed_role = 0;

SELECT 'member', r.name, m.name
FROM sys.database_role_members AS rm
JOIN sys.database_principals AS r ON r.principal_id = rm.role_principal_id
JOIN sys.database_principals AS m ON m.principal_id = rm.member_principal_id
WHERE m.principal_id > 4;

SELECT 'permission', p.class_desc,
  CASE p.class
    WHEN 0 THEN DB_NAME() COLLATE DATABASE_DEFAULT
    WHEN 1 THEN (OBJECT_SCHEMA_NAME(p.major_id) + '.' + OBJECT_NAME(p.major_id)) COLLATE DATABASE_DEFAULT
    WHEN 3 THEN SCHEMA_NAME(p.major_id) COLLATE DATABASE_DEFAULT
    WHEN 4 THEN USER_NAME(p.major_id) COLLATE DATABASE_DEFAULT
    WHEN 6 THEN (SELECT (SCHEMA_NAME(schema_id) + '.' + name) COLLATE DATABASE_DEFAULT FROM sys.types
      WHERE user_type_id = p.major_id)
  END,
  COL_NAME(p.major_id, p.minor_id), p.permission_name, p.state_desc, USER_NAME(p.grantee_principal_id),
  USER_NAME(p.grantor_principal_id)
FROM sys.database_permissions AS p
WHERE p.grantee_principal_id > 4;

SELECT 'login', l.name, l.type_desc, l.is_disabled, l.default_database_name, l.default_language_name,
  s.is_policy_checked, s.is_expiration_checked, LOGINPROPERTY(l.name, 'IsMustChange'), c.name
FROM sys.server_principals AS l
LEFT JOIN sys.sql_logins AS s ON s.principal_id = l.principal_id
LEFT JOIN sys.credentials AS c ON c.credential_id = l.credential_id
WHERE l.name LIKE /*SCRATCH*/;

SELECT 'database', d.name, d.collation_name
FROM sys.databases AS d
WHERE d.name LIKE /*SCRATCH*/;
