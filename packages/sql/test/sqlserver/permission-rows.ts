// The SQL Server oracle's permission sweep (T8): GRANT of every permission
// permissions.ts knows, with no ON, with a bare `ON x`, and on every securable
// class (and CREDENTIAL::, which no server reads), each a `stmt` row whose
// `expect` comes from permissions.ts's table. The union rule
// (acceptance.test.ts) then holds that table to both servers' answers, so it
// can't drift from them. These rows join ORACLE_ROWS only: they stay out of
// the printer, parity, format and cross-mode corpora (objects-rows.ts holds a
// sample of GRANTs for those), and are never executed.

import { CLASSES, permissionNames, permissionTakes } from "../../src/sqlserver/permissions";
import type { StmtRow } from "./oracle-corpus";

/** The pairs only SQL Server 2022 reads (`-` for no ON, `""` for a bare ON name), from the sweep. */
const ONLY_2022: Readonly<Record<string, readonly string[]>> = {
  "ALTER ANY DATABASE EVENT SESSION ADD EVENT": ["-", "DATABASE"],
  "ALTER ANY DATABASE EVENT SESSION ADD TARGET": ["-", "DATABASE"],
  "ALTER ANY DATABASE EVENT SESSION DISABLE": ["-", "DATABASE"],
  "ALTER ANY DATABASE EVENT SESSION DROP EVENT": ["-", "DATABASE"],
  "ALTER ANY DATABASE EVENT SESSION DROP TARGET": ["-", "DATABASE"],
  "ALTER ANY DATABASE EVENT SESSION ENABLE": ["-", "DATABASE"],
  "ALTER ANY DATABASE EVENT SESSION OPTION": ["-", "DATABASE"],
  "ALTER ANY EVENT SESSION ADD EVENT": ["-", "SERVER"],
  "ALTER ANY EVENT SESSION ADD TARGET": ["-", "SERVER"],
  "ALTER ANY EVENT SESSION DISABLE": ["-", "SERVER"],
  "ALTER ANY EVENT SESSION DROP EVENT": ["-", "SERVER"],
  "ALTER ANY EVENT SESSION DROP TARGET": ["-", "SERVER"],
  "ALTER ANY EVENT SESSION ENABLE": ["-", "SERVER"],
  "ALTER ANY EVENT SESSION OPTION": ["-", "SERVER"],
  "ALTER ANY EXTERNAL JOB": ["-", "DATABASE"],
  "ALTER ANY EXTERNAL STREAM": ["-", "DATABASE"],
  "ALTER LEDGER CONFIGURATION": ["-", "DATABASE"],
  "ALTER LEDGER": ["-", "DATABASE"],
  "CREATE ANY DATABASE EVENT SESSION": ["-", "DATABASE"],
  "CREATE ANY EVENT SESSION": ["-", "SERVER"],
  "CREATE LOGIN": ["-", "SERVER"],
  "CREATE USER": ["-", "DATABASE"],
  "DROP ANY DATABASE EVENT SESSION": ["-", "DATABASE"],
  "DROP ANY EVENT SESSION": ["-", "SERVER"],
  "ENABLE LEDGER": ["-", "DATABASE"],
  "EXECUTE ANY EXTERNAL ENDPOINT": ["-", "DATABASE"],
  UNMASK: ["OBJECT", "SCHEMA", ""],
  "VIEW ANY CRYPTOGRAPHICALLY SECURED DEFINITION": ["-", "SERVER"],
  "VIEW ANY ERROR LOG": ["-", "SERVER"],
  "VIEW ANY PERFORMANCE DEFINITION": ["-", "SERVER"],
  "VIEW ANY SECURITY DEFINITION": ["-", "SERVER"],
  "VIEW CRYPTOGRAPHICALLY SECURED DEFINITION": ["-", "DATABASE"],
  "VIEW DATABASE PERFORMANCE STATE": ["-", "DATABASE"],
  "VIEW DATABASE SECURITY AUDIT": ["-", "DATABASE"],
  "VIEW DATABASE SECURITY STATE": ["-", "DATABASE"],
  "VIEW LEDGER CONTENT": ["-", "DATABASE"],
  "VIEW PERFORMANCE DEFINITION": ["-", "DATABASE"],
  "VIEW SECURITY DEFINITION": ["-", "DATABASE"],
  "VIEW SERVER PERFORMANCE STATE": ["-", "SERVER"],
  "VIEW SERVER SECURITY AUDIT": ["-", "SERVER"],
  "VIEW SERVER SECURITY STATE": ["-", "SERVER"],
};

/** Pairs SQL Server 2019 reads and then refuses with a check of its own. */
const CHECKS_2019: Readonly<Record<string, string>> = {
  "ADMINISTER BULK OPERATIONS": "2019 refuses the permission on Linux (16202)",
};

const row = (permission: string, cls: string | null): StmtRow => {
  const on = cls === null ? "" : cls === "" ? " ON x" : ` ON ${cls}::x`;
  const stmt = `GRANT ${permission}${on} TO t8_u3`;
  // CREDENTIAL:: is no class the servers read, ALL's included.
  const takes = cls !== "CREDENTIAL" && permissionTakes(permission === "ALL PRIVILEGES" ? "ALL" : permission, cls);
  const only = ONLY_2022[permission]?.includes(cls === null ? "-" : cls) ? ("2022" as const) : undefined;
  const check = takes && CHECKS_2019[permission] !== undefined && (cls === null || cls === "SERVER");
  return {
    stmt,
    expect: takes ? "accepted" : "rejected",
    ...(only !== undefined && { only }),
    note: `${check ? "check: " : ""}permission sweep: ${permission}${on}${check ? `: ${CHECKS_2019[permission]}` : ""}`,
  };
};

/** Every permission with no ON, a bare ON name and each class, plus ALL and ALL PRIVILEGES. */
export const permissionRows = (): StmtRow[] => {
  const out: StmtRow[] = [];
  for (const permission of [...permissionNames(), "ALL", "ALL PRIVILEGES"]) {
    for (const cls of [null, "", ...CLASSES, "CREDENTIAL"]) out.push(row(permission, cls));
  }
  return out;
};
