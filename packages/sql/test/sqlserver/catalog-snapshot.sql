-- The catalog snapshot (oracle.test.ts): flat queries over the catalog views,
-- each row tagged with what it describes, for every user table of the current
-- database (or, in tempdb, the tables the runner's filter names). Object and
-- data space ids are replaced by names, and the names the server makes up
-- (system-named constraints and the indexes behind them) by their kind; the
-- runner sorts the rows, so their order doesn't matter. Simple queries compile
-- quickly, where one nested FOR JSON query took 0.4 s a run.
-- The runner replaces `/*TABLES*/` with its filter and, on SQL Server 2019,
-- drops each line that ends in `-- 2022` (columns 2019's catalog lacks).
SELECT 'table', SCHEMA_NAME(t.schema_id), t.name, t.temporal_type_desc, OBJECT_NAME(t.history_table_id),
  t.lock_escalation_desc, lob.name, fs.name, t.is_memory_optimized, t.durability_desc,
  t.history_retention_period, t.history_retention_period_unit_desc
  , t.ledger_type_desc -- 2022
FROM sys.tables AS t
LEFT JOIN sys.data_spaces AS lob ON lob.data_space_id = t.lob_data_space_id
LEFT JOIN sys.data_spaces AS fs ON fs.data_space_id = t.filestream_data_space_id
WHERE t.is_ms_shipped = 0 /*TABLES*/;

SELECT 'column', t.name, c.column_id, c.name, TYPE_NAME(c.user_type_id), c.max_length, c.precision, c.scale,
  c.collation_name, c.is_nullable, c.is_rowguidcol, c.is_sparse, c.is_filestream, c.generated_always_type_desc,
  c.is_hidden, c.is_masked, c.encryption_type_desc, k.name,
  CAST(i.seed_value AS nvarchar(40)), CAST(i.increment_value AS nvarchar(40)), i.is_not_for_replication,
  cc.definition, cc.is_persisted, m.masking_function
FROM sys.columns AS c
JOIN sys.tables AS t ON t.object_id = c.object_id
LEFT JOIN sys.column_encryption_keys AS k ON k.column_encryption_key_id = c.column_encryption_key_id
LEFT JOIN sys.identity_columns AS i ON i.object_id = c.object_id AND i.column_id = c.column_id
LEFT JOIN sys.computed_columns AS cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
LEFT JOIN sys.masked_columns AS m ON m.object_id = c.object_id AND m.column_id = c.column_id
WHERE t.is_ms_shipped = 0 /*TABLES*/;

SELECT 'default', t.name, COL_NAME(d.parent_object_id, d.parent_column_id),
  CASE WHEN d.is_system_named = 1 THEN 'system' ELSE d.name END, d.definition
FROM sys.default_constraints AS d
JOIN sys.tables AS t ON t.object_id = d.parent_object_id
WHERE t.is_ms_shipped = 0 /*TABLES*/;

SELECT 'check', t.name, COL_NAME(k.parent_object_id, NULLIF(k.parent_column_id, 0)),
  CASE WHEN k.is_system_named = 1 THEN 'system' ELSE k.name END, k.definition, k.is_disabled, k.is_not_trusted,
  k.is_not_for_replication
FROM sys.check_constraints AS k
JOIN sys.tables AS t ON t.object_id = k.parent_object_id
WHERE t.is_ms_shipped = 0 /*TABLES*/;

SELECT 'index', t.name, CASE WHEN kc.is_system_named = 1 THEN N'system ' + kc.type COLLATE Latin1_General_BIN ELSE x.name COLLATE Latin1_General_BIN END, x.type_desc,
  x.is_unique, x.is_primary_key, x.is_unique_constraint, x.fill_factor, x.is_padded, x.ignore_dup_key,
  x.allow_row_locks, x.allow_page_locks, x.optimize_for_sequential_key, x.has_filter, x.filter_definition,
  ds.name, ds.type_desc, h.bucket_count
FROM sys.indexes AS x
JOIN sys.tables AS t ON t.object_id = x.object_id
LEFT JOIN sys.key_constraints AS kc ON kc.parent_object_id = x.object_id AND kc.unique_index_id = x.index_id
LEFT JOIN sys.data_spaces AS ds ON ds.data_space_id = x.data_space_id
LEFT JOIN sys.hash_indexes AS h ON h.object_id = x.object_id AND h.index_id = x.index_id
WHERE t.is_ms_shipped = 0 /*TABLES*/;

SELECT 'index column', t.name, CASE WHEN kc.is_system_named = 1 THEN N'system ' + kc.type COLLATE Latin1_General_BIN ELSE x.name COLLATE Latin1_General_BIN END,
  COL_NAME(ic.object_id, ic.column_id), ic.key_ordinal, ic.is_descending_key, ic.is_included_column,
  ic.partition_ordinal
  , ic.column_store_order_ordinal -- 2022
FROM sys.index_columns AS ic
JOIN sys.indexes AS x ON x.object_id = ic.object_id AND x.index_id = ic.index_id
JOIN sys.tables AS t ON t.object_id = ic.object_id
LEFT JOIN sys.key_constraints AS kc ON kc.parent_object_id = x.object_id AND kc.unique_index_id = x.index_id
WHERE t.is_ms_shipped = 0 /*TABLES*/;

SELECT 'partition', t.name, CASE WHEN kc.is_system_named = 1 THEN N'system ' + kc.type COLLATE Latin1_General_BIN ELSE x.name COLLATE Latin1_General_BIN END,
  p.partition_number, p.data_compression_desc
  , p.xml_compression_desc -- 2022
FROM sys.partitions AS p
JOIN sys.indexes AS x ON x.object_id = p.object_id AND x.index_id = p.index_id
JOIN sys.tables AS t ON t.object_id = p.object_id
LEFT JOIN sys.key_constraints AS kc ON kc.parent_object_id = x.object_id AND kc.unique_index_id = x.index_id
WHERE t.is_ms_shipped = 0 /*TABLES*/;

SELECT 'foreign key', t.name, CASE WHEN f.is_system_named = 1 THEN 'system' ELSE f.name END,
  OBJECT_NAME(f.referenced_object_id), f.delete_referential_action_desc, f.update_referential_action_desc,
  f.is_disabled, f.is_not_trusted, f.is_not_for_replication
FROM sys.foreign_keys AS f
JOIN sys.tables AS t ON t.object_id = f.parent_object_id
WHERE t.is_ms_shipped = 0 /*TABLES*/;

SELECT 'foreign key column', t.name, CASE WHEN f.is_system_named = 1 THEN 'system' ELSE f.name END,
  fc.constraint_column_id, COL_NAME(fc.parent_object_id, fc.parent_column_id),
  COL_NAME(fc.referenced_object_id, fc.referenced_column_id)
FROM sys.foreign_key_columns AS fc
JOIN sys.foreign_keys AS f ON f.object_id = fc.constraint_object_id
JOIN sys.tables AS t ON t.object_id = fc.parent_object_id
WHERE t.is_ms_shipped = 0 /*TABLES*/;

SELECT 'period', t.name, COL_NAME(p.object_id, p.start_column_id), COL_NAME(p.object_id, p.end_column_id)
FROM sys.periods AS p
JOIN sys.tables AS t ON t.object_id = p.object_id
WHERE t.is_ms_shipped = 0 /*TABLES*/;

SELECT 'trigger', t.name, tr.name, tr.is_disabled
FROM sys.triggers AS tr
JOIN sys.tables AS t ON t.object_id = tr.parent_id
WHERE t.is_ms_shipped = 0 /*TABLES*/;

SELECT 'change tracking', t.name, ct.is_track_columns_updated_on
FROM sys.change_tracking_tables AS ct
JOIN sys.tables AS t ON t.object_id = ct.object_id
WHERE t.is_ms_shipped = 0 /*TABLES*/;
