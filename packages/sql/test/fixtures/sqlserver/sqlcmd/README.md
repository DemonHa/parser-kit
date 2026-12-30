# SQL Server scripts in sqlcmd mode

`sqlpackage-deploy.sql` is `sqlpackage /Action:Script`'s output whole, sqlcmd
header included (`:setvar`, `:on error exit`, the SQLCMD-detection block, and
the two `USE [$(DatabaseName)]` batches), with only its BOM dropped and its line
ends made LF. `../sqlpackage-deploy.sql` is the same script with those parts
removed. `script.test.ts` holds `diagnoseScript` to it: an error for each
sqlcmd command line, and every batch read, the derived fixture's among them.

It lives in this subfolder because `parseScript` refuses sqlcmd command lines,
so it stays out of the fixture checks and the oracle's runs, which read only
`../*.sql`.

## Making it

sqlpackage 170.4.83.3 (`https://aka.ms/sqlpackage-linux`), SQL Server 2022
(16.0.4335.5, the oracle's image) on Linux, 2026-12-30. The source database is
`../sqlpackage-deploy.sql` run with `sqlcmd -I` into an empty database
`fx_source`; the target is an empty database `fx_empty` (the connection strings
are placeholders):

```sh
sqlpackage /Action:Extract /SourceConnectionString:"Server=<host>,<port>;User Id=sa;Password=<pw>;TrustServerCertificate=True;Database=fx_source" /TargetFile:fx.dacpac
sqlpackage /Action:Script /SourceFile:fx.dacpac /TargetConnectionString:"Server=<host>,<port>;User Id=sa;Password=<pw>;TrustServerCertificate=True;Database=fx_empty" /OutputPath:deploy.sql
sed '1s/^\xEF\xBB\xBF//; s/\r$//' deploy.sql > sqlpackage-deploy.sql
```

From its first object on, the output is `../sqlpackage-deploy.sql`'s body line
for line, but for the second `USE` batch.
